import { EntryApprovalStatus, type Prisma } from "@prisma/client";
import { NextResponse, type NextRequest } from "next/server";

import { requireApiPermission } from "@/lib/auth/api-guard";
import { canSeeCosts } from "@/lib/cost-visibility-server";
import { filterRecognizedApprovedExpenses } from "@/lib/financial-expense-recognition";
import { andWhere, cursorFromRow, keysetWhere, listPagingMetaForAppliedWindow, parseListPaging, prismaPageArgs, sliceListPage, windowedDateFilter } from "@/lib/list-paging";
import { prisma } from "@/lib/prisma";
import { buildRecognizedSpendContext } from "@/lib/recognized-spend-context";
import { withCompanyRequest } from "@/lib/db/company-context";

export const runtime = "nodejs";

async function handleGET(request: NextRequest) {
  const auth = await requireApiPermission(request, "inventory:view");
  if (!auth.ok) {
    return auth.response;
  }
  // dec4 §1 cost toggle: this is the expense list, so it is money for every role.
  if (!(await canSeeCosts(auth.session.role))) return NextResponse.json({ message: "Forbidden: costs are hidden for your role." }, { status: 403 });

  const fromDate = parseDate(request.nextUrl.searchParams.get("from") || "");
  const toDate = parseDate(request.nextUrl.searchParams.get("to") || "");
  const clientId = nullableFilter(request.nextUrl.searchParams.get("clientId"));
  const rigId = nullableFilter(request.nextUrl.searchParams.get("rigId"));
  const projectId = nullableFilter(request.nextUrl.searchParams.get("projectId"));
  const recognizedOnly = parseBoolean(request.nextUrl.searchParams.get("recognizedOnly"));
  const lockedProjectScope = Boolean(projectId);
  const effectiveRecognizedOnly = lockedProjectScope ? true : recognizedOnly;
  const scopedClientId = lockedProjectScope ? null : clientId;
  const scopedRigId = lockedProjectScope ? null : rigId;
  const search = request.nextUrl.searchParams;
  const parsedPaging = parseListPaging(search, { hasExplicitRange: search.has("from") || search.has("to") });
  if (!parsedPaging.ok) {
    return NextResponse.json({ message: parsedPaging.message }, { status: 400 });
  }
  const { paging } = parsedPaging;
  const expenseId = paging ? nullableFilter(search.get("expenseId")) : null;
  const category = paging ? nullableFilter(search.get("category")) : null;
  const status = paging ? Object.values(EntryApprovalStatus).find((value) => value === search.get("status")) : undefined;
  const range = fromDate || toDate
    ? { gte: fromDate ? startOfDayUtc(fromDate) : undefined, lte: toDate ? endOfDayUtc(toDate) : undefined }
    : null;
  const date = expenseId ? null : windowedDateFilter(status === "SUBMITTED" ? null : paging, range);

  const where: Prisma.ExpenseWhereInput = {
    ...(scopedClientId ? { clientId: scopedClientId } : {}),
    ...(scopedRigId ? { rigId: scopedRigId } : {}),
    ...(projectId ? { projectId } : {}),
    ...(expenseId ? { id: expenseId } : {}),
    ...(category ? { category } : {}),
    ...(status ? { approvalStatus: status } : {}),
    ...(date && (paging?.windowFrom && !status
      ? { OR: [{ date }, { approvalStatus: "SUBMITTED" }] }
      : { date }))
  };

  const listWhere = andWhere(where, keysetWhere(paging?.cursor ?? null, ["date", "createdAt"]));
  const rows = await prisma.expense.findMany({
    where: listWhere,
    orderBy: [{ date: "desc" }, { createdAt: "desc" }, ...(paging ? [{ id: "desc" } as const] : [])],
    ...(paging ? prismaPageArgs(paging) : {}),
    include: {
      client: { select: { id: true, name: true } },
      project: { select: { id: true, name: true } },
      rig: { select: { id: true, rigCode: true } },
      enteredBy: { select: { id: true, fullName: true } },
      approvedBy: { select: { id: true, fullName: true } },
      inventoryMovements: {
        orderBy: [{ date: "desc" }, { createdAt: "desc" }],
        include: {
          item: { select: { id: true, name: true, sku: true } },
          project: { select: { id: true, name: true } },
          rig: { select: { id: true, rigCode: true } },
          drillReport: { select: { id: true, holeNumber: true, date: true } },
          maintenanceRequest: { select: { id: true, requestCode: true, status: true } }
        }
      }
    }
  });

  const page = paging
    ? sliceListPage(rows, paging.limit, (row) => cursorFromRow(row, [row.date, row.createdAt], paging.direction))
    : { rows, nextCursor: null };
  const statsRows = paging ? await prisma.expense.findMany({
    where,
    select: {
      id: true,
      approvalStatus: true,
      entrySource: true,
      notes: true,
      receiptNumber: true,
      receiptUrl: true,
      inventoryMovements: { select: { id: true }, take: 1 }
    }
  }) : rows;
  const recognizedResult = await filterRecognizedApprovedExpenses(statsRows);
  const recognizedIds = new Set(recognizedResult.expenses.map((entry) => entry.id));
  const classifiedContext = await buildRecognizedSpendContext({
    clientId: scopedClientId,
    rigId: scopedRigId,
    projectId,
    fromDate: expenseId ? null : fromDate || paging?.windowFrom || null,
    toDate: expenseId ? null : toDate || null
  });
  const classificationByExpenseId = new Map(
    classifiedContext.classifiedRows.map((entry) => [entry.expenseId, entry])
  );
  const scopedRows = effectiveRecognizedOnly
    ? page.rows.filter((row) => recognizedIds.has(row.id))
    : page.rows;

  return NextResponse.json({
    data: scopedRows.map((row) => ({
      id: row.id,
      date: row.date,
      amount: row.amount,
      category: row.category,
      subcategory: row.subcategory,
      entrySource: row.entrySource,
      vendor: row.vendor,
      receiptNumber: row.receiptNumber,
      receiptUrl: row.receiptUrl,
      approvalStatus: row.approvalStatus,
      submittedAt: row.submittedAt,
      approvedAt: row.approvedAt,
      rejectionReason: row.rejectionReason,
      notes: row.notes,
      client: row.client,
      project: row.project,
      rig: row.rig,
      enteredBy: row.enteredBy,
      approvedBy: row.approvedBy,
      recognized: recognizedIds.has(row.id),
      purposeBucket: classificationByExpenseId.get(row.id)?.purposeBucket || null,
      purposeLabel: classificationByExpenseId.get(row.id)?.purposeLabel || null,
      purposeTraceability: classificationByExpenseId.get(row.id)?.traceability || null,
      inventoryMovements: row.inventoryMovements.map((movement) => ({
        id: movement.id,
        date: movement.date,
        movementType: movement.movementType,
        quantity: movement.quantity,
        unitCost: movement.unitCost,
        totalCost: movement.totalCost,
        traReceiptNumber: movement.traReceiptNumber,
        supplierInvoiceNumber: movement.supplierInvoiceNumber,
        receiptUrl: movement.receiptUrl,
        notes: movement.notes,
        item: movement.item,
        project: movement.project,
        rig: movement.rig,
        drillReport: movement.drillReport,
        maintenanceRequest: movement.maintenanceRequest
      }))
    })),
    meta: {
      total: effectiveRecognizedOnly ? recognizedIds.size : statsRows.length,
      recognizedCount: recognizedIds.size,
      pendingRecognitionCount: effectiveRecognizedOnly ? 0 : statsRows.filter(
        (row) => row.approvalStatus === "APPROVED" && !recognizedIds.has(row.id)
      ).length,
      counts: queueCountsForExpenses(
        effectiveRecognizedOnly ? statsRows.filter((row) => recognizedIds.has(row.id)) : statsRows,
        recognizedIds
      ),
      filters: {
        projectId,
        clientId: scopedClientId,
        rigId: scopedRigId
      },
      ...(paging ? { paging: listPagingMetaForAppliedWindow(paging, page.nextCursor, date) } : {})
    }
  });
}


function queueCountsForExpenses(
  rows: Array<{
    id: string;
    approvalStatus: string;
    entrySource: string | null;
    notes: string | null;
    receiptNumber: string | null;
    receiptUrl: string | null;
    inventoryMovements: Array<{ id: string }>;
  }>,
  recognizedIds: Set<string>
) {
  const counts = {
    total: rows.length,
    UNLINKED: 0,
    PENDING_APPROVAL: 0,
    NEEDS_RECOGNITION: 0,
    COST_RECOGNIZED: 0
  };
  for (const row of rows) {
    const linked =
      row.inventoryMovements.length > 0 ||
      Boolean(row.receiptNumber || row.receiptUrl) ||
      `${row.entrySource || ""} ${row.notes || ""}`.toLowerCase().includes("issue");
    const status = !linked
      ? "UNLINKED"
      : recognizedIds.has(row.id)
        ? "COST_RECOGNIZED"
        : row.approvalStatus === "APPROVED"
          ? "NEEDS_RECOGNITION"
          : "PENDING_APPROVAL";
    counts[status] += 1;
  }
  return counts;
}

function nullableFilter(value: string | null) {
  if (!value) {
    return null;
  }
  const normalized = value.trim();
  if (!normalized || normalized.toLowerCase() === "all") {
    return null;
  }
  return normalized;
}

function parseDate(value: string) {
  if (!value) {
    return null;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return parsed;
}

function startOfDayUtc(date: Date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 0, 0, 0, 0));
}

function endOfDayUtc(date: Date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 23, 59, 59, 999));
}

function parseBoolean(value: string | null) {
  if (!value) {
    return false;
  }
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

export const GET = withCompanyRequest(handleGET);
