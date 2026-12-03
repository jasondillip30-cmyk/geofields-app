// GF-7: creates a non-stock PROJECT_SERVICE request (truck/crane hire, other site service, pump-to-rig
// fuel). It lives in its own module to keep the requisitions route under the file-size cap.
// Raising a service request is intent only. It is not a cost and writes no inventory movement.
import { NextResponse } from "next/server";

import type { AuthSession } from "@/lib/auth/session-types";
import { auditActorFromSession, recordAuditLog } from "@/lib/audit";
import { roundCurrency } from "@/lib/inventory-server";
import { prisma } from "@/lib/prisma";
import { unclosedProjectWhere } from "@/lib/project-status-policy";
import {
  buildRequisitionCode,
  PURCHASE_REQUISITION_REPORT_TYPE,
  type PurchaseRequisitionPayload
} from "@/lib/requisition-workflow";
import {
  canRaiseOrPostServiceRequisition,
  isServiceRigRequired,
  parseServiceCurrency,
  parseServiceDate,
  parseServiceType,
  serviceExpenseCategory,
  serviceTypeLabel,
  type ServiceDetails,
  isServiceNoteRequired
} from "@/lib/service-requisition";

type ServiceCreateResult =
  | { ok: true; row: { id: string; reportDate: Date; createdAt: Date; updatedAt: Date }; payload: PurchaseRequisitionPayload }
  | { ok: false; response: NextResponse };

function fail(message: string, status: number): ServiceCreateResult {
  return { ok: false, response: NextResponse.json({ message }, { status }) };
}

function text(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function nullableId(value: unknown) {
  const normalized = text(value);
  return normalized && normalized !== "all" ? normalized : null;
}

function optionalPositive(value: unknown): number | null | "invalid" {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? roundCurrency(parsed) : "invalid";
}

export async function createServiceRequisition(
  session: AuthSession,
  body: Record<string, unknown> | null
): Promise<ServiceCreateResult> {
  if (!canRaiseOrPostServiceRequisition(session.role)) {
    return fail("Only Office, Managers and Admins can raise a service request.", 403);
  }
  const serviceType = parseServiceType(body?.serviceType);
  if (!serviceType) {
    return fail("Choose the request type: truck hire, crane hire, other site service, fuel pumped to a rig, or other.", 400);
  }
  const serviceDate = parseServiceDate(body?.serviceDate);
  if (!serviceDate) {
    return fail("Enter the service date (YYYY-MM-DD).", 400);
  }
  const estimatedAmount = optionalPositive(body?.estimatedAmount);
  const litres = optionalPositive(body?.litres);
  if (estimatedAmount === "invalid" || litres === "invalid") {
    return fail("Estimated amount and litres must be positive numbers when given.", 400);
  }
  const estimateCurrency = estimatedAmount === null ? null : parseServiceCurrency(body?.estimateCurrency);
  if (estimatedAmount !== null && !estimateCurrency) {
    return fail("Choose the estimate currency: USD or TZS.", 400);
  }
  if (litres !== null && serviceType !== "PUMP_TO_RIG_FUEL") {
    return fail("Litres only apply to fuel pumped to a rig.", 400);
  }
  if (isServiceNoteRequired(serviceType) && text(body?.notes).length < 3) {
    return fail("Say what this cost is for (for example, camp food or travel).", 400);
  }

  const projectId = nullableId(body?.projectId);
  if (!projectId) {
    return fail("Choose the project this service is for.", 400);
  }
  const rigId = nullableId(body?.rigId);
  if (isServiceRigRequired(serviceType) && !rigId) {
    return fail(`${serviceTypeLabel(serviceType)} needs a rig.`, 400);
  }
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { id: true, clientId: true }
  });
  if (!project) {
    return fail("Selected project was not found.", 404);
  }
  const stillOpen = await prisma.project.findFirst({
    where: { id: projectId, ...unclosedProjectWhere() },
    select: { id: true }
  });
  if (!stillOpen) {
    return fail("This project is closed and cannot take a new service request.", 409);
  }
  if (rigId && !(await prisma.rig.findUnique({ where: { id: rigId }, select: { id: true } }))) {
    return fail("Selected rig was not found.", 404);
  }

  let requestedVendorId = nullableId(body?.requestedVendorId);
  let requestedVendorName = text(body?.requestedVendorName) || null;
  if (requestedVendorId) {
    const vendor = await prisma.inventorySupplier.findUnique({
      where: { id: requestedVendorId },
      select: { id: true, name: true }
    });
    if (!vendor) {
      return fail("Selected vendor was not found.", 404);
    }
    requestedVendorName = vendor.name;
  } else if (requestedVendorName) {
    const byName = await prisma.inventorySupplier.findFirst({
      where: { name: { equals: requestedVendorName, mode: "insensitive" } },
      select: { id: true, name: true }
    });
    requestedVendorId = byName?.id ?? null;
    requestedVendorName = byName?.name ?? requestedVendorName;
  }

  const service: ServiceDetails = {
    serviceType,
    serviceDate,
    estimatedAmount,
    estimateCurrency,
    litres
  };
  // Totals are USD. A TZS estimate stays in `service` and is not shown as dollars.
  const estimatedUsd = estimateCurrency === "USD" && estimatedAmount !== null ? estimatedAmount : 0;
  const submittedAt = new Date();
  const payload: PurchaseRequisitionPayload = {
    schemaVersion: 1,
    requisitionCode: buildRequisitionCode(submittedAt),
    type: "PROJECT_SERVICE",
    status: "SUBMITTED",
    liveProjectSpendType: null,
    category: serviceExpenseCategory(serviceType),
    subcategory: serviceTypeLabel(serviceType),
    categoryId: null,
    subcategoryId: null,
    requestedVendorId,
    requestedVendorName,
    stockLocationId: null,
    notes: text(body?.notes) || null,
    sourceUsageRequestId: null,
    service,
    submittedAt: submittedAt.toISOString(),
    submittedBy: { userId: session.userId, name: session.name, role: session.role },
    approval: {
      approvedAt: null,
      approvedBy: null,
      rejectedAt: null,
      rejectedBy: null,
      rejectionReason: null,
      lineItemMode: "FULL_ONLY"
    },
    context: {
      clientId: project.clientId,
      projectId: project.id,
      rigId,
      maintenanceRequestId: null,
      breakdownReportId: null
    },
    lineItems: [
      {
        id: "line-1",
        description: serviceTypeLabel(serviceType),
        quantity: 1,
        estimatedUnitCost: estimatedUsd,
        estimatedTotalCost: estimatedUsd,
        notes: null
      }
    ],
    totals: { estimatedTotalCost: estimatedUsd, approvedTotalCost: estimatedUsd, actualPostedCost: 0 },
    purchase: {
      receiptSubmissionId: null,
      receiptNumber: null,
      supplierName: null,
      expenseId: null,
      movementCount: 0,
      postedAt: null
    }
  };

  const row = await prisma.$transaction(async (tx) => {
    const created = await tx.summaryReport.create({
      data: {
        reportType: PURCHASE_REQUISITION_REPORT_TYPE,
        reportDate: submittedAt,
        clientId: project.clientId,
        projectId: project.id,
        payloadJson: JSON.stringify(payload),
        generatedById: session.userId
      }
    });
    await recordAuditLog({
      db: tx,
      module: "expenses",
      entityType: "purchase_requisition",
      entityId: created.id,
      action: "submit",
      description: `${session.name} submitted service request ${payload.requisitionCode} (${serviceTypeLabel(serviceType)}).`,
      after: {
        requisitionCode: payload.requisitionCode,
        type: payload.type,
        status: payload.status,
        serviceType,
        serviceDate,
        estimatedAmount,
        estimateCurrency,
        litres,
        projectId: project.id,
        rigId
      },
      actor: auditActorFromSession(session)
    });
    return created;
  });

  return { ok: true, row, payload };
}
