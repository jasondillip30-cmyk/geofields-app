import type { Prisma } from "@prisma/client";
import { NextResponse, type NextRequest } from "next/server";

import { requireApiPermission } from "@/lib/auth/api-guard";
import { auditActorFromSession, recordAuditLog } from "@/lib/audit";
import {
  buildDateFilter,
  nullableFilter,
  parseDateOrNull,
  parseMovementType,
  parseNumeric,
  resolveExpenseApprovalStatus,
  resolveExpenseCategoryFromInventoryCategory,
  roundCurrency
} from "@/lib/inventory-server";
import { prisma } from "@/lib/prisma";
import { postStockCorrection } from "@/lib/inventory-stock-corrections";
import { lockInventoryStock } from "@/lib/inventory-stock-lock";
import { ReceiptUploadRejected, savePrivateReceiptUpload } from "@/lib/private-receipt-storage";
import { readReceiptFormData } from "@/lib/receipt-upload-request";
import { invalidCostInputMessage } from "@/lib/cost-input-validation";
import { withCompanyRequest } from "@/lib/db/company-context";

export const runtime = "nodejs";

const movementInclude = {
  item: {
    select: {
      id: true,
      name: true,
      sku: true,
      category: true,
      quantityInStock: true,
      minimumStockLevel: true,
      unitCost: true
    }
  },
  performedBy: { select: { id: true, fullName: true, role: true } },
  client: { select: { id: true, name: true } },
  rig: { select: { id: true, rigCode: true } },
  project: { select: { id: true, name: true } },
  drillReport: { select: { id: true, holeNumber: true, date: true } },
  maintenanceRequest: { select: { id: true, requestCode: true, status: true } },
  breakdownReport: { select: { id: true, title: true, status: true, severity: true } },
  expense: { select: { id: true, amount: true, category: true, approvalStatus: true } },
  supplier: { select: { id: true, name: true } },
  locationFrom: { select: { id: true, name: true } },
  locationTo: { select: { id: true, name: true } }
} as const;

interface ParsedMovementInput {
  itemId: string;
  movementType: "IN" | "OUT" | "ADJUSTMENT" | "TRANSFER";
  quantity: number;
  unitCost: number | null;
  totalCost: number | null;
  date: Date;
  notes: string | null;
  rigId: string | null;
  projectId: string | null;
  drillReportId: string | null;
  clientId: string | null;
  maintenanceRequestId: string | null;
  breakdownReportId: string | null;
  expenseId: string | null;
  supplierId: string | null;
  locationFromId: string | null;
  locationToId: string | null;
  traReceiptNumber: string | null;
  supplierInvoiceNumber: string | null;
  receiptUrl: string | null;
  receiptFileName: string | null;
  createExpense: boolean;
  allowNegativeStock: boolean;
}

async function handleGET(request: NextRequest) {
  const auth = await requireApiPermission(request, "inventory:view");
  if (!auth.ok) {
    return auth.response;
  }

  const fromDate = parseDateOrNull(request.nextUrl.searchParams.get("from"));
  const toDate = parseDateOrNull(request.nextUrl.searchParams.get("to"), true);
  const itemId = nullableFilter(request.nextUrl.searchParams.get("itemId"));
  const movementType = parseMovementType(request.nextUrl.searchParams.get("movementType"));
  const rigId = nullableFilter(request.nextUrl.searchParams.get("rigId"));
  const projectId = nullableFilter(request.nextUrl.searchParams.get("projectId"));
  const projectView = nullableFilter(request.nextUrl.searchParams.get("projectView"));
  const clientId = nullableFilter(request.nextUrl.searchParams.get("clientId"));
  const maintenanceRequestId = nullableFilter(request.nextUrl.searchParams.get("maintenanceRequestId"));
  const breakdownReportId = nullableFilter(request.nextUrl.searchParams.get("breakdownReportId"));
  const drillReportId = nullableFilter(request.nextUrl.searchParams.get("drillReportId"));
  const supplierId = nullableFilter(request.nextUrl.searchParams.get("supplierId"));
  const date = buildDateFilter(fromDate, toDate);

  const lockedProjectScope = Boolean(projectId);
  const lockedProjectOperationalView = lockedProjectScope && projectView === "locked";

  const movementTypeFilter: Prisma.InventoryMovementWhereInput = lockedProjectOperationalView
    ? {
        movementType: {
          in: ["IN", "OUT"]
        }
      }
    : movementType
      ? { movementType }
      : {};

  const where: Prisma.InventoryMovementWhereInput = {
    ...(itemId ? { itemId } : {}),
    ...movementTypeFilter,
    ...(projectId ? { projectId } : {}),
    ...(drillReportId ? { drillReportId } : {}),
    ...(!lockedProjectScope && rigId ? { rigId } : {}),
    ...(!lockedProjectScope && clientId ? { clientId } : {}),
    ...(maintenanceRequestId ? { maintenanceRequestId } : {}),
    ...(breakdownReportId ? { breakdownReportId } : {}),
    ...(supplierId ? { supplierId } : {}),
    ...(date ? { date } : {})
  };

  const movements = await prisma.inventoryMovement.findMany({
    where,
    include: movementInclude,
    orderBy: [{ date: "desc" }, { createdAt: "desc" }]
  });

  const totals = movements.reduce(
    (acc, movement) => {
      if (movement.movementType === "IN") {
        acc.in += movement.quantity;
      } else if (movement.movementType === "OUT") {
        acc.out += movement.quantity;
      } else if (movement.movementType === "ADJUSTMENT") {
        acc.adjustment += movement.quantity;
      } else {
        acc.transfer += movement.quantity;
      }
      acc.totalCost += movement.totalCost || 0;
      return acc;
    },
    { in: 0, out: 0, adjustment: 0, transfer: 0, totalCost: 0 }
  );

  return NextResponse.json({
    data: movements,
    meta: {
      count: movements.length,
      filters: {
        projectId: projectId || "all",
        clientId: clientId || "all",
        rigId: rigId || "all",
        projectView: projectView || "all"
      },
      totals: {
        in: roundCurrency(totals.in),
        out: roundCurrency(totals.out),
        adjustment: roundCurrency(totals.adjustment),
        transfer: roundCurrency(totals.transfer),
        totalCost: roundCurrency(totals.totalCost)
      }
    }
  });
}

async function handlePOST(request: NextRequest) {
  const auth = await requireApiPermission(request, "inventory:manage");
  if (!auth.ok) {
    return auth.response;
  }

  const parsed = await parseMovementInput(request, auth.session.userId);
  if (!parsed.ok) {
    return parsed.response;
  }
  const input = parsed.value;
  if (input.movementType === "ADJUSTMENT") {
    if (input.createExpense || input.expenseId || input.allowNegativeStock) {
      return NextResponse.json({ message: "Stock adjustments cannot post expenses or allow negative stock." }, { status: 400 });
    }
    return postStockCorrection({ itemId: input.itemId, quantity: input.quantity }, input.notes, auth.session);
  }
  // C1 (Bore P1-2): raw stock IN/OUT bypasses the controlled workflows. Stock leaves through an
  // Office-approved usage request and arrives through receipt follow-up on an approved requisition.
  if (input.movementType === "IN" || input.movementType === "OUT") {
    return NextResponse.json(
      {
        message: input.movementType === "OUT"
          ? "Stock is issued only through an Office-approved usage request."
          : "Stock is received only through receipt follow-up on an approved requisition."
      },
      // 400, not 403: no role may post a raw IN/OUT here (Bore C1/C3), so this is an unsupported request.
      { status: 400 }
    );
  }
  if (input.createExpense || input.expenseId || input.allowNegativeStock || input.projectId) {
    return NextResponse.json(
      { message: "Stock transfers move stock between locations. They cannot post expenses, charge a project, or allow negative stock." },
      { status: 400 }
    );
  }

  const [item, project, rig, drillReport, maintenanceRequest, breakdownReport, expense, supplier, locationFrom, locationTo] =
    await Promise.all([
    prisma.inventoryItem.findUnique({
      where: { id: input.itemId },
      select: {
        id: true,
        name: true,
        sku: true,
        category: true,
        quantityInStock: true,
        minimumStockLevel: true,
        unitCost: true,
        locationId: true
      }
    }),
    input.projectId
      ? prisma.project.findUnique({
          where: { id: input.projectId },
          select: { id: true, clientId: true, name: true }
        })
      : Promise.resolve(null),
    input.rigId
      ? prisma.rig.findUnique({
          where: { id: input.rigId },
          select: { id: true, rigCode: true }
        })
      : Promise.resolve(null),
    input.drillReportId
      ? prisma.drillReport.findUnique({
          where: { id: input.drillReportId },
          select: { id: true, projectId: true, rigId: true }
        })
      : Promise.resolve(null),
    input.maintenanceRequestId
      ? prisma.maintenanceRequest.findUnique({
          where: { id: input.maintenanceRequestId },
          select: { id: true, requestCode: true, status: true, breakdownReportId: true }
        })
      : Promise.resolve(null),
    input.breakdownReportId
      ? prisma.breakdownReport.findUnique({
          where: { id: input.breakdownReportId },
          select: { id: true, rigId: true, projectId: true }
        })
      : Promise.resolve(null),
    input.expenseId
      ? prisma.expense.findUnique({
          where: { id: input.expenseId },
          select: { id: true }
        })
      : Promise.resolve(null),
    input.supplierId
      ? prisma.inventorySupplier.findUnique({
          where: { id: input.supplierId },
          select: { id: true, name: true }
        })
      : Promise.resolve(null),
    input.locationFromId
      ? prisma.inventoryLocation.findUnique({
          where: { id: input.locationFromId },
          select: { id: true, name: true }
        })
      : Promise.resolve(null),
    input.locationToId
      ? prisma.inventoryLocation.findUnique({
          where: { id: input.locationToId },
          select: { id: true, name: true }
        })
      : Promise.resolve(null)
  ]);

  if (!item) {
    return NextResponse.json({ message: "Inventory item not found." }, { status: 404 });
  }
  if (input.projectId && !project) {
    return NextResponse.json({ message: "Project not found." }, { status: 404 });
  }
  if (input.rigId && !rig) {
    return NextResponse.json({ message: "Rig not found." }, { status: 404 });
  }
  if (input.drillReportId && !drillReport) {
    return NextResponse.json({ message: "Drilling report not found." }, { status: 404 });
  }
  if (input.maintenanceRequestId && !maintenanceRequest) {
    return NextResponse.json({ message: "Maintenance request not found." }, { status: 404 });
  }
  if (input.breakdownReportId && !breakdownReport) {
    return NextResponse.json({ message: "Breakdown report not found." }, { status: 404 });
  }
  if (input.expenseId && !expense) {
    return NextResponse.json({ message: "Linked expense not found." }, { status: 404 });
  }
  if (input.supplierId && !supplier) {
    return NextResponse.json({ message: "Supplier not found." }, { status: 404 });
  }
  if (input.locationFromId && !locationFrom) {
    return NextResponse.json({ message: "From location not found." }, { status: 404 });
  }
  if (input.locationToId && !locationTo) {
    return NextResponse.json({ message: "To location not found." }, { status: 404 });
  }
  if (
    input.breakdownReportId &&
    maintenanceRequest?.breakdownReportId &&
    maintenanceRequest.breakdownReportId !== input.breakdownReportId
  ) {
    return NextResponse.json(
      {
        message:
          "Selected maintenance request is linked to a different breakdown. Align maintenance and breakdown linkage before recording movement."
      },
      { status: 400 }
    );
  }
  if (input.breakdownReportId && breakdownReport && input.projectId && breakdownReport.projectId !== input.projectId) {
    return NextResponse.json(
      {
        message: "Selected breakdown does not belong to the selected project."
      },
      { status: 400 }
    );
  }
  if (input.breakdownReportId && breakdownReport && input.rigId && breakdownReport.rigId !== input.rigId) {
    return NextResponse.json(
      {
        message: "Selected breakdown does not belong to the selected rig."
      },
      { status: 400 }
    );
  }
  if (input.drillReportId && drillReport && input.projectId && drillReport.projectId !== input.projectId) {
    return NextResponse.json(
      { message: "Selected drilling report does not belong to the selected project." },
      { status: 400 }
    );
  }
  if (input.drillReportId && drillReport && input.rigId && drillReport.rigId !== input.rigId) {
    return NextResponse.json(
      { message: "Selected drilling report does not belong to the selected rig." },
      { status: 400 }
    );
  }

  let resolvedClientId = input.clientId;
  if (project?.clientId) {
    resolvedClientId = project.clientId;
  }
  if (input.clientId && project?.clientId && input.clientId !== project.clientId) {
    return NextResponse.json(
      { message: "Selected project does not belong to the selected client." },
      { status: 400 }
    );
  }

  const resolvedBreakdownReportId =
    input.breakdownReportId || maintenanceRequest?.breakdownReportId || null;

  const result = await prisma.$transaction(async (tx) => {
    await lockInventoryStock(tx, [item.id]);
    const current = await tx.inventoryItem.findUnique({ where: { id: item.id } });
    if (!current) return { status: 404, message: "Inventory item not found." } as const;
    const deltaQuantity = resolveDeltaQuantity(input.movementType, input.quantity);
    const nextStock = roundCurrency(current.quantityInStock + deltaQuantity);
    if (nextStock < 0 && !(input.allowNegativeStock && auth.session.role === "ADMIN")) {
      return {
        status: 409,
        message: `Stock cannot go negative. Current stock: ${current.quantityInStock}, requested change: ${deltaQuantity}.`
      } as const;
    }
    const effectiveUnitCost = input.unitCost ?? current.unitCost;
    const totalCost = input.totalCost !== null
      ? roundCurrency(input.totalCost)
      : roundCurrency(Math.abs(input.quantity) * Math.max(0, effectiveUnitCost || 0));
    // A cost left blank is stored as null, never 0: only a typed cost, or the item's own known unit cost, is saved.
    const costKnown = input.unitCost !== null || (effectiveUnitCost || 0) > 0;
    const storedUnitCost = input.unitCost !== null ? input.unitCost : costKnown ? effectiveUnitCost : null;
    const storedTotalCost = input.totalCost !== null || costKnown ? totalCost : null;
    const nextLocationId = input.movementType === "TRANSFER" || input.movementType === "IN"
      ? input.locationToId || current.locationId
      : current.locationId;

    let createdExpenseId = input.expenseId;
    if (!createdExpenseId && input.createExpense) {
      const expenseApprovalStatus = resolveExpenseApprovalStatus({
        role: auth.session.role,
        linkedMaintenanceStatus: maintenanceRequest?.status || null
      });
      const submittedAt = expenseApprovalStatus === "DRAFT" ? null : new Date();
      const approvedAt = expenseApprovalStatus === "APPROVED" ? new Date() : null;
      const approvedById = expenseApprovalStatus === "APPROVED" ? auth.session.userId : null;
      const expense = await tx.expense.create({
        data: {
          date: input.date,
          amount: totalCost,
          category: resolveExpenseCategoryFromInventoryCategory(item.category),
          subcategory: item.name,
          entrySource: "INVENTORY",
          vendor: supplier?.name || null,
          notes: input.notes || `Inventory movement ${input.movementType} for ${item.name}`,
          receiptUrl: input.receiptUrl,
          receiptFileName: input.receiptFileName,
          enteredByUserId: auth.session.userId,
          submittedAt,
          approvedById,
          approvalStatus: expenseApprovalStatus,
          approvedAt,
          clientId: resolvedClientId,
          projectId: input.projectId,
          rigId: input.rigId
        }
      });
      createdExpenseId = expense.id;
    }

    const createdMovement = await tx.inventoryMovement.create({
      data: {
        itemId: item.id,
        movementType: input.movementType,
        quantity: roundCurrency(input.quantity),
        unitCost: storedUnitCost,
        totalCost: storedTotalCost,
        date: input.date,
        performedByUserId: auth.session.userId,
        clientId: resolvedClientId,
        rigId: input.rigId,
        projectId: input.projectId,
        drillReportId: input.drillReportId,
        maintenanceRequestId: input.maintenanceRequestId,
        breakdownReportId: resolvedBreakdownReportId,
        expenseId: createdExpenseId,
        supplierId: input.supplierId,
        locationFromId: input.locationFromId,
        locationToId: input.locationToId,
        traReceiptNumber: input.traReceiptNumber,
        supplierInvoiceNumber: input.supplierInvoiceNumber,
        receiptUrl: input.receiptUrl,
        receiptFileName: input.receiptFileName,
        notes: input.notes
      },
      include: movementInclude
    });

    await tx.inventoryItem.update({
      where: { id: item.id },
      data: {
        quantityInStock: nextStock,
        unitCost: input.movementType === "IN" && input.unitCost !== null ? input.unitCost : undefined,
        locationId: nextLocationId
      }
    });

    await recordAuditLog({
      db: tx,
      module: "inventory",
      entityType: "inventory_movement",
      entityId: createdMovement.id,
      action: "create",
      description: `${auth.session.name} recorded ${input.movementType} movement for ${item.name}.`,
      after: {
        movementId: createdMovement.id,
        itemId: item.id,
        movementType: input.movementType,
        quantity: input.quantity,
        maintenanceRequestId: input.maintenanceRequestId,
        drillReportId: input.drillReportId,
        breakdownReportId: resolvedBreakdownReportId,
        totalCost,
        previousStock: current.quantityInStock,
        nextStock
      },
      actor: auditActorFromSession(auth.session)
    });

    return { data: createdMovement, meta: { previousStock: current.quantityInStock, nextStock } };
  });

  if ("message" in result) return NextResponse.json({ message: result.message }, { status: result.status });
  return NextResponse.json(result, { status: 201 });
}

async function parseMovementInput(request: NextRequest, owner: string) {
  const contentType = request.headers.get("content-type") || "";

  if (contentType.includes("multipart/form-data")) {
    // Scout F10: the size limit (4 MB) is enforced here (413), not by Next's body cap (which made this a 500).
    const read = await readReceiptFormData(request);
    if (!read.ok) return { ok: false as const, response: NextResponse.json({ message: read.message }, { status: read.status }) };
    const formData = read.form;

    const movementType = parseMovementType(asString(formData.get("movementType")));
    const quantity = parseNumeric(asString(formData.get("quantity")));
    const date = parseDateOrNull(asString(formData.get("date"))) || new Date();
    const formCostError = invalidCostInputMessage(
      [
        { label: "Unit cost", value: asString(formData.get("unitCost")) },
        { label: "Total cost", value: asString(formData.get("totalCost")) }
      ],
      { allowBlank: true }
    );
    if (formCostError) {
      return { ok: false as const, response: NextResponse.json({ message: formCostError }, { status: 400 }) };
    }
    const unitCost = nullableNumber(asString(formData.get("unitCost")));
    const totalCost = nullableNumber(asString(formData.get("totalCost")));
    const itemId = asString(formData.get("itemId"));

    const validationError = validateMovementInput({
      itemId,
      movementType,
      quantity
    });
    if (validationError) {
      return {
        ok: false as const,
        response: NextResponse.json({ message: validationError }, { status: 400 })
      };
    }

    const upload = formData.get("receipt");
    let savedReceipt = null;
    if (upload instanceof File && movementType !== "ADJUSTMENT") {
      try {
        savedReceipt = await savePrivateReceiptUpload(owner, upload);
      } catch (error) {
        // Batch C #1: size cap and type allowlist (magic bytes).
        if (error instanceof ReceiptUploadRejected) return { ok: false as const, response: NextResponse.json({ message: error.message }, { status: error.status }) };
        return { ok: false as const, response: NextResponse.json({ message: "Receipt could not be saved." }, { status: 503 }) };
      }
    }

    return {
      ok: true as const,
      value: {
        itemId,
        movementType: movementType as ParsedMovementInput["movementType"],
        quantity: quantity as number,
        unitCost,
        totalCost,
        date,
        notes: nullableString(asString(formData.get("notes"))),
        rigId: nullableString(asString(formData.get("rigId"))),
        projectId: nullableString(asString(formData.get("projectId"))),
        drillReportId: nullableString(asString(formData.get("drillReportId"))),
        clientId: nullableString(asString(formData.get("clientId"))),
        maintenanceRequestId: nullableString(asString(formData.get("maintenanceRequestId"))),
        breakdownReportId: nullableString(asString(formData.get("breakdownReportId"))),
        expenseId: nullableString(asString(formData.get("expenseId"))),
        supplierId: nullableString(asString(formData.get("supplierId"))),
        locationFromId: nullableString(asString(formData.get("locationFromId"))),
        locationToId: nullableString(asString(formData.get("locationToId"))),
        traReceiptNumber: nullableString(asString(formData.get("traReceiptNumber"))),
        supplierInvoiceNumber: nullableString(asString(formData.get("supplierInvoiceNumber"))),
        receiptUrl: savedReceipt?.receiptUrl || nullableString(asString(formData.get("receiptUrl"))),
        receiptFileName: savedReceipt?.receiptFileName || null,
        createExpense: parseBoolean(asString(formData.get("createExpense"))),
        allowNegativeStock: parseBoolean(asString(formData.get("allowNegativeStock")))
      }
    };
  }

  const body = await request.json().catch(() => null);
  const movementType = parseMovementType(body?.movementType);
  const quantity = parseNumeric(body?.quantity);
  const itemId = typeof body?.itemId === "string" ? body.itemId.trim() : "";
  const validationError = validateMovementInput({
    itemId,
    movementType,
    quantity
  });
  if (validationError) {
    return {
      ok: false as const,
      response: NextResponse.json({ message: validationError }, { status: 400 })
    };
  }

  const jsonCostError = invalidCostInputMessage([
    { label: "Unit cost", value: body?.unitCost },
    { label: "Total cost", value: body?.totalCost }
  ]);
  if (jsonCostError) {
    return { ok: false as const, response: NextResponse.json({ message: jsonCostError }, { status: 400 }) };
  }
  const date = parseDateOrNull(typeof body?.date === "string" ? body.date : null) || new Date();
  const unitCost = body?.unitCost === undefined || body?.unitCost === null ? null : parseNumeric(body.unitCost);
  const totalCost = body?.totalCost === undefined || body?.totalCost === null ? null : parseNumeric(body.totalCost);

  return {
    ok: true as const,
    value: {
      itemId,
      movementType: movementType as ParsedMovementInput["movementType"],
      quantity: quantity as number,
      unitCost,
      totalCost,
      date,
      notes: typeof body?.notes === "string" ? body.notes.trim() : null,
      rigId: nullableString(typeof body?.rigId === "string" ? body.rigId : ""),
      projectId: nullableString(typeof body?.projectId === "string" ? body.projectId : ""),
      drillReportId: nullableString(typeof body?.drillReportId === "string" ? body.drillReportId : ""),
      clientId: nullableString(typeof body?.clientId === "string" ? body.clientId : ""),
      maintenanceRequestId: nullableString(
        typeof body?.maintenanceRequestId === "string" ? body.maintenanceRequestId : ""
      ),
      breakdownReportId: nullableString(
        typeof body?.breakdownReportId === "string" ? body.breakdownReportId : ""
      ),
      expenseId: nullableString(typeof body?.expenseId === "string" ? body.expenseId : ""),
      supplierId: nullableString(typeof body?.supplierId === "string" ? body.supplierId : ""),
      locationFromId: nullableString(typeof body?.locationFromId === "string" ? body.locationFromId : ""),
      locationToId: nullableString(typeof body?.locationToId === "string" ? body.locationToId : ""),
      traReceiptNumber: nullableString(typeof body?.traReceiptNumber === "string" ? body.traReceiptNumber : ""),
      supplierInvoiceNumber: nullableString(
        typeof body?.supplierInvoiceNumber === "string" ? body.supplierInvoiceNumber : ""
      ),
      receiptUrl: nullableString(typeof body?.receiptUrl === "string" ? body.receiptUrl : ""),
      receiptFileName: null,
      createExpense: Boolean(body?.createExpense),
      allowNegativeStock: Boolean(body?.allowNegativeStock)
    }
  };
}

function validateMovementInput({
  itemId,
  movementType,
  quantity
}: {
  itemId: string;
  movementType: ReturnType<typeof parseMovementType>;
  quantity: number | null;
}) {
  if (!itemId || !movementType || quantity === null) {
    return "itemId, movementType, and numeric quantity are required.";
  }
  if ((movementType === "IN" || movementType === "OUT" || movementType === "TRANSFER") && quantity <= 0) {
    return "quantity must be greater than 0 for IN/OUT/TRANSFER movements.";
  }
  if (movementType === "ADJUSTMENT" && quantity === 0) {
    return "quantity cannot be 0 for ADJUSTMENT movement.";
  }
  return null;
}

function resolveDeltaQuantity(
  movementType: ParsedMovementInput["movementType"],
  quantity: number
) {
  if (movementType === "IN") {
    return quantity;
  }
  if (movementType === "OUT") {
    return -quantity;
  }
  if (movementType === "ADJUSTMENT") {
    return quantity;
  }
  return 0;
}

function parseBoolean(value: string) {
  const normalized = value.trim().toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "on";
}

function asString(value: FormDataEntryValue | null) {
  return typeof value === "string" ? value.trim() : "";
}

function nullableString(value: string) {
  return value ? value : null;
}

function nullableNumber(value: string) {
  if (!value) {
    return null;
  }
  const parsed = parseNumeric(value);
  if (parsed === null) {
    return null;
  }
  return parsed;
}

export const GET = withCompanyRequest(handleGET);
export const POST = withCompanyRequest(handlePOST);
