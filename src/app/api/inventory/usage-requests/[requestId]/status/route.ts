import { Prisma } from "@prisma/client";
import { NextResponse, type NextRequest } from "next/server";

import { auditActorFromSession, recordAuditLog } from "@/lib/audit";
import { authorizeStockUsageDecision, requireStockUsageDecider } from "@/lib/app-settings/stock-usage-guard";
import {
  deriveInventoryUsageContextType,
  deriveInventoryUsageReasonType
} from "@/lib/inventory-usage-context";
import { roundCurrency } from "@/lib/inventory-server";
import { lockInventoryStock } from "@/lib/inventory-stock-lock";
import { crossCompanyNotFound, isCrossCompanyReferenceError } from "@/lib/db/tenant-errors";
import { prisma } from "@/lib/prisma";
import { withCompanyRequest } from "@/lib/db/company-context";

const includeRequest = {
  item: {
    select: {
      id: true,
      name: true,
      sku: true,
      category: true,
      quantityInStock: true,
      unitCost: true,
      locationId: true
    }
  },
  project: {
    select: {
      id: true,
      clientId: true
    }
  },
  drillReport: {
    select: {
      id: true,
      holeNumber: true
    }
  },
  maintenanceRequest: {
    select: {
      id: true,
      requestCode: true,
      status: true,
      breakdownReportId: true
    }
  },
  requestedBy: {
    select: {
      id: true,
      fullName: true
    }
  }
} as const;

async function handlePOST(
  request: NextRequest,
  context: { params: Promise<{ requestId: string }> }
) {
  const auth = await requireStockUsageDecider(request);
  if (!auth.ok) {
    return auth.response;
  }

  const { requestId } = await context.params;
  if (!requestId) {
    return NextResponse.json({ message: "Request ID is required." }, { status: 400 });
  }

  const payload = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const action = typeof payload?.action === "string" ? payload.action.toLowerCase() : "";
  const note = typeof payload?.note === "string" ? payload.note.trim() : "";
  if (action !== "approve" && action !== "issue" && action !== "reject") {
    return NextResponse.json({ message: "Action must be approve, issue, or reject." }, { status: 400 });
  }

  let existing = await prisma.inventoryUsageRequest.findUnique({
    where: { id: requestId },
    include: includeRequest
  });
  // Q11 F-7: stock that arrived later (even from an unlinked delivery) makes a waiting request issuable.
  if (existing?.status === "WAITING_FOR_STOCK" && existing.item.quantityInStock >= existing.quantity) {
    const promoted = await prisma.inventoryUsageRequest.updateMany({
      where: { id: existing.id, status: "WAITING_FOR_STOCK" },
      data: { status: "READY_TO_ISSUE" }
    });
    if (promoted.count > 0) {
      existing = await prisma.inventoryUsageRequest.findUnique({ where: { id: requestId }, include: includeRequest });
    }
  }

  if (!existing) {
    return NextResponse.json({ message: "Usage request not found." }, { status: 404 });
  }
  if (
    existing.status !== "SUBMITTED" &&
    existing.status !== "PENDING" &&
    existing.status !== "READY_TO_ISSUE"
  ) {
    return NextResponse.json({ message: "Only submitted or ready-to-issue requests can be updated." }, { status: 409 });
  }
  if (action === "issue" && existing.status !== "READY_TO_ISSUE") {
    return NextResponse.json({ message: "Only a ready-to-issue request can be issued." }, { status: 409 });
  }

  if (action === "reject" && note.length < 3) {
    return NextResponse.json({ message: "Rejection reason must be at least 3 characters." }, { status: 400 });
  }

  // GF-6 S5: decided at action time against the current setting.
  const decision = await authorizeStockUsageDecision({
    session: auth.session,
    requestedById: existing.requestedById,
    action
  });
  if (!decision.ok) return decision.response;
  const selfApprovedExtra = decision.selfApprovedRule
    ? { selfApproved: true, rule: decision.selfApprovedRule }
    : {};

  if (action === "reject") {
    const rejected = await prisma.$transaction(async (tx) => {
      const changed = await tx.inventoryUsageRequest.updateMany({
        where: { id: requestId, status: existing.status, approvedMovementId: null },
        data: {
          status: "REJECTED",
          decisionNote: note,
          decidedById: auth.session.userId,
          decidedAt: new Date()
        }
      });
      if (changed.count === 0) return null;
      const next = await tx.inventoryUsageRequest.findUniqueOrThrow({ where: { id: requestId } });
      await recordAuditLog({
        db: tx,
        module: "inventory_usage_requests",
        entityType: "inventory_usage_request",
        entityId: next.id,
        action: "reject",
        description: `${auth.session.name} rejected usage request ${next.id}.`,
        before: { status: existing.status },
        after: { status: next.status, decisionNote: next.decisionNote },
        actor: auditActorFromSession(auth.session)
      });
      return next;
    }).catch((error: unknown) => {
      if (isCrossCompanyReferenceError(error)) return "not_found" as const;
      throw error;
    });
    if (rejected === "not_found") {
      return NextResponse.json({ message: "Usage request not found." }, { status: 404 });
    }
    if (!rejected) {
      return NextResponse.json({ message: "Usage request has already changed. Refresh and try again." }, { status: 409 });
    }
    return NextResponse.json({ data: rejected });
  }

  const now = new Date();
  const movementDate = existing.requestedForDate || now;
  const contextType = deriveInventoryUsageContextType({
    explicitContextType: existing.contextType,
    explicitReasonType: null,
    maintenanceRequestId: existing.maintenanceRequestId,
    breakdownReportId: existing.breakdownReportId || existing.maintenanceRequest?.breakdownReportId || null,
    drillReportId: existing.drillReportId
  });
  const resolvedBreakdownReportId =
    existing.breakdownReportId ||
    existing.maintenanceRequest?.breakdownReportId ||
    null;
  const movementBreakdownReportId =
    resolvedBreakdownReportId || existing.maintenanceRequest?.breakdownReportId || null;
  const noteReason = existing.reason;

  if (contextType === "DRILLING_REPORT") {
    try {
      const approved = await prisma.$transaction(async (tx) => {
        const approvalLock = await tx.inventoryUsageRequest.updateMany({
          where: {
            id: existing.id,
            status: { in: ["SUBMITTED", "PENDING", "READY_TO_ISSUE"] },
            approvedMovementId: null
          },
          data: {
            status: "APPROVED",
            decisionNote: note || null,
            decidedById: auth.session.userId,
            decidedAt: now
          }
        });

        if (approvalLock.count === 0) {
          throw new Error("UsageRequestAlreadyProcessed");
        }

        const next = await tx.inventoryUsageRequest.findUniqueOrThrow({
          where: { id: existing.id }
        });

        await recordAuditLog({
          db: tx,
          module: "inventory_usage_requests",
          entityType: "inventory_usage_request",
          entityId: next.id,
          action: "approve",
          description: `${auth.session.name} approved usage request ${next.id}.`,
          before: { status: existing.status, contextType },
          after: {
            status: next.status,
            contextType,
            approvedMovementId: next.approvedMovementId,
            effect: "authorization_only",
            ...selfApprovedExtra
          },
          actor: auditActorFromSession(auth.session)
        });

        return next;
      });

      return NextResponse.json({
        data: approved,
        movementId: null,
        expenseId: null
      });
    } catch (error) {
      if (error instanceof Error && error.message === "UsageRequestAlreadyProcessed") {
        return NextResponse.json(
          { message: "Usage request has already been processed." },
          { status: 409 }
        );
      }
      const notFound = crossCompanyNotFound(error, "Usage request not found.");
      if (notFound) return notFound;
      console.error("[inventory/usage-requests:status]", {
        errorName: error instanceof Error ? error.name : "UnknownError",
        message: error instanceof Error ? error.message : String(error),
        ...(error instanceof Prisma.PrismaClientKnownRequestError
          ? {
              prismaCode: error.code,
              prismaMeta: error.meta || null
            }
          : {})
      });
      return NextResponse.json(
        { message: "Failed to update usage request status." },
        { status: 500 }
      );
    }
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      const approvalLock = await tx.inventoryUsageRequest.updateMany({
        where: {
          id: existing.id,
          status: { in: ["SUBMITTED", "PENDING", "READY_TO_ISSUE"] },
          approvedMovementId: null
        },
        data: {
          status: "APPROVED",
          decisionNote: note || null,
          decidedById: auth.session.userId,
          decidedAt: now,
          breakdownReportId: existing.maintenanceRequestId ? null : resolvedBreakdownReportId
        }
      });

      if (approvalLock.count === 0) {
        throw new Error("UsageRequestAlreadyProcessed");
      }

      await lockInventoryStock(tx, [existing.itemId]);
      const currentItem = await tx.inventoryItem.findUnique({
        where: { id: existing.itemId },
        select: { id: true, quantityInStock: true, unitCost: true, locationId: true }
      });

      if (!currentItem) {
        throw new Error("Inventory item not found.");
      }

      if (currentItem.quantityInStock < existing.quantity) {
        throw new Error("Not enough stock");
      }

      const nextStock = roundCurrency(currentItem.quantityInStock - existing.quantity);
      const unitCost = currentItem.unitCost || 0;
      const totalCost = roundCurrency(existing.quantity * unitCost);
      const reasonType = deriveInventoryUsageReasonType({
        explicitReasonType: existing.contextType,
        maintenanceRequestId: existing.maintenanceRequestId,
        breakdownReportId: resolvedBreakdownReportId,
        drillReportId: existing.drillReportId
      });
      const expenseCategory =
        reasonType === "BREAKDOWN"
          ? "Breakdown"
          : reasonType === "MAINTENANCE"
            ? "Maintenance"
            : "Inventory Usage";
      const expense = await tx.expense.create({
        data: {
          date: movementDate,
          amount: totalCost,
          category: expenseCategory,
          subcategory: existing.item.name,
          entrySource: "INVENTORY_USAGE",
          vendor: null,
          notes: `Recognized from approved inventory usage request ${existing.id}${
            noteReason ? `: ${noteReason}` : ""
          }`,
          enteredByUserId: existing.requestedById || auth.session.userId,
          submittedAt: existing.createdAt,
          approvedById: auth.session.userId,
          approvalStatus: "APPROVED",
          approvedAt: now,
          clientId: existing.project?.clientId || null,
          projectId: existing.projectId,
          rigId: existing.rigId,
          quantity: roundCurrency(existing.quantity),
          unitCost
        }
      });

      const movement = await tx.inventoryMovement.create({
        data: {
          itemId: existing.itemId,
          movementType: "OUT",
          contextType,
          quantity: roundCurrency(existing.quantity),
          unitCost,
          totalCost,
          date: movementDate,
          performedByUserId: auth.session.userId,
          clientId: existing.project?.clientId || null,
          projectId: existing.projectId,
          rigId: existing.rigId,
          drillReportId: existing.drillReportId,
          maintenanceRequestId: existing.maintenanceRequestId,
          breakdownReportId: movementBreakdownReportId,
          expenseId: expense.id,
          locationFromId: existing.locationId || currentItem.locationId || null,
          notes: `Approved usage request ${existing.id}${noteReason ? `: ${noteReason}` : ""}`
        }
      });

      await tx.inventoryItem.update({
        where: { id: existing.itemId },
        data: {
          quantityInStock: nextStock
        }
      });

      const approved = await tx.inventoryUsageRequest.update({
        where: { id: existing.id },
        data: {
          approvedMovementId: movement.id
        }
      });

      await recordAuditLog({
        db: tx,
        module: "inventory_usage_requests",
        entityType: "inventory_usage_request",
        entityId: approved.id,
        action: existing.status === "READY_TO_ISSUE" ? "issue" : "approve",
        description: `${auth.session.name} ${existing.status === "READY_TO_ISSUE" ? "issued" : "approved"} usage request ${approved.id}.`,
        before: { status: existing.status, stock: currentItem.quantityInStock },
        after: {
          status: approved.status,
          breakdownReportId: approved.breakdownReportId,
          approvedMovementId: approved.approvedMovementId,
          movementBreakdownReportId,
          recognizedExpenseId: expense.id,
          stock: nextStock,
          ...selfApprovedExtra
        },
        actor: auditActorFromSession(auth.session)
      });

      return { approved, movementId: movement.id, expenseId: expense.id };
    });

    return NextResponse.json({
      data: result.approved,
      movementId: result.movementId,
      expenseId: result.expenseId
    });
  } catch (error) {
    if (error instanceof Error) {
      if (error.message === "UsageRequestAlreadyProcessed") {
        return NextResponse.json(
          { message: "Usage request has already been processed." },
          { status: 409 }
        );
      }
      if (error.message === "Not enough stock") {
        return NextResponse.json({ message: "Not enough stock" }, { status: 409 });
      }
      if (error.message === "Inventory item not found.") {
        return NextResponse.json({ message: "Inventory item not found." }, { status: 404 });
      }
    }
    if (isBreakdownLinkageSchemaMismatch(error)) {
      return NextResponse.json(
        {
          message:
            "Database schema is out of sync for inventory movement linkage. Missing breakdown linkage column(s) in the current database.",
          code: "SCHEMA_OUT_OF_SYNC",
          nextStep:
            "Fix DATABASE_URL, then run: npx prisma migrate dev --name inventory_breakdown_linkage_hardening. If local migration state is intentionally reset, run npx prisma db push."
        },
        { status: 500 }
      );
    }
    const notFound = crossCompanyNotFound(error, "Usage request not found.");
    if (notFound) return notFound;
    console.error("[inventory/usage-requests:status]", {
      errorName: error instanceof Error ? error.name : "UnknownError",
      message: error instanceof Error ? error.message : String(error),
      ...(error instanceof Prisma.PrismaClientKnownRequestError
        ? {
            prismaCode: error.code,
            prismaMeta: error.meta || null
          }
        : {})
    });
    return NextResponse.json(
      { message: "Failed to update usage request status." },
      { status: 500 }
    );
  }
}

function isBreakdownLinkageSchemaMismatch(error: unknown) {
  const message = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2022") {
    const column = `${(error.meta as { column?: unknown } | undefined)?.column || ""}`.toLowerCase();
    if (column.includes("breakdownreportid") || message.includes("breakdownreportid")) {
      return true;
    }
  }
  return (
    message.includes("column") &&
    message.includes("breakdownreportid") &&
    (message.includes("does not exist") || message.includes("unknown"))
  );
}

export const POST = withCompanyRequest(handlePOST);
