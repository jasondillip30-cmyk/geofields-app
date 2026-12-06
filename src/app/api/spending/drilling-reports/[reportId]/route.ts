import { NextResponse, type NextRequest } from "next/server";
import { canSeeCosts } from "@/lib/cost-visibility-server";
import type { Prisma } from "@prisma/client";

import { requireAnyApiPermission } from "@/lib/auth/api-guard";
import { canAccess } from "@/lib/auth/permissions";
import { withFinancialDrillReportApproval } from "@/lib/financial-approval-policy";
import { prisma } from "@/lib/prisma";
import { withCompanyRequest } from "@/lib/db/company-context";
import { withStoredBillableAmounts } from "@/lib/billing/stored-amounts";

const reportInclude = {
  client: { select: { id: true, name: true } },
  project: { select: { id: true, name: true, status: true } },
  rig: { select: { id: true, rigCode: true, status: true } },
  submittedBy: { select: { id: true, fullName: true } },
  approvedBy: { select: { id: true, fullName: true } },
  inventoryMovements: {
    where: {
      movementType: "OUT",
      contextType: "DRILLING_REPORT"
    },
    orderBy: { date: "desc" },
    select: {
      id: true,
      date: true,
      quantity: true,
      totalCost: true,
      item: {
        select: {
          id: true,
          name: true,
          sku: true
        }
      }
    }
  }
} as const;

type DrillReportWithSpendingInclude = Prisma.DrillReportGetPayload<{
  include: typeof reportInclude;
}>;

async function handleGET(
  request: NextRequest,
  { params }: { params: Promise<{ reportId: string }> }
) {
  const auth = await requireAnyApiPermission(request, ["finance:view", "drilling:view"]);
  if (!auth.ok) {
    return auth.response;
  }
  const canViewFinance = canAccess(auth.session.role, "finance:view") && (await canSeeCosts(auth.session.role)); // dec4 §1 cost toggle

  const { reportId } = await params;
  if (!reportId) {
    return NextResponse.json({ message: "Report ID is required." }, { status: 400 });
  }

  const fromDate = parseDateOrNull(request.nextUrl.searchParams.get("from"));
  const toDate = parseDateOrNull(request.nextUrl.searchParams.get("to"), true);
  const rawClientId = nullableFilter(request.nextUrl.searchParams.get("clientId"));
  const rawRigId = nullableFilter(request.nextUrl.searchParams.get("rigId"));
  const projectId = nullableFilter(request.nextUrl.searchParams.get("projectId"));
  const clientId = projectId ? null : rawClientId;
  const rigId = projectId ? null : rawRigId;

  const where = withFinancialDrillReportApproval({
    id: reportId,
    ...(projectId ? { projectId } : {}),
    ...(clientId ? { clientId } : {}),
    ...(rigId ? { rigId } : {}),
    ...(fromDate || toDate
      ? {
          date: {
            ...(fromDate ? { gte: fromDate } : {}),
            ...(toDate ? { lte: toDate } : {})
          }
        }
      : {})
  });

  const report = await prisma.drillReport.findFirst({
    where,
    include: reportInclude
  });

  if (!report) {
    return NextResponse.json({ message: "Drilling report not found in this scope." }, { status: 404 });
  }

  // Stored amount is the truth; only the legacy never-priced rule recomputes. Skipped when the viewer cannot see money (the response redacts it anyway).
  const [priced] = canViewFinance ? await withStoredBillableAmounts(prisma, [report]) : [report];
  return NextResponse.json({
    data: buildResponseReport(priced, canViewFinance)
  });
}

function nullableFilter(value: string | null) {
  return value && value !== "all" ? value : null;
}

function parseDateOrNull(value: string | null, endOfDay = false) {
  if (!value) {
    return null;
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  if (endOfDay) {
    parsed.setUTCHours(23, 59, 59, 999);
  } else {
    parsed.setUTCHours(0, 0, 0, 0);
  }
  return parsed;
}

function safeNumber(value: unknown) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function buildResponseReport(
  report: DrillReportWithSpendingInclude,
  canViewFinance: boolean
) {
  return {
    id: report.id,
    date: report.date,
    holeNumber: report.holeNumber,
    areaLocation: report.areaLocation,
    fromMeter: safeNumber(report.fromMeter),
    toMeter: safeNumber(report.toMeter),
    totalMetersDrilled: safeNumber(report.totalMetersDrilled),
    workHours: safeNumber(report.workHours),
    rigMoves: safeNumber(report.rigMoves),
    setupHours: safeNumber((report as { setupHours?: unknown }).setupHours), // F-SS3: pack / move / set-up hours (hours, not money)
    standbyHours: safeNumber(report.standbyHours),
    delayHours: safeNumber(report.delayHours),
    delayReasonCategory: report.delayReasonCategory,
    delayReasonNote: report.delayReasonNote,
    holeContinuityOverrideReason: report.holeContinuityOverrideReason,
    leadOperatorName: report.leadOperatorName,
    assistantCount: safeNumber(report.assistantCount),
    operatorCrew: report.operatorCrew,
    // Scout F-RA4: no money key at all (not a 0 stand-in) without finance:view and costs ON.
    ...(canViewFinance ? { billableAmount: safeNumber(report.billableAmount) } : {}),
    // F-SS3: stored REVIEW flags (item codes only, never money), so an under-billed report shows Needs review like the review view
    billingReview: (report as { billingReview?: unknown }).billingReview ?? null,
    comments: report.comments,
    createdAt: report.createdAt,
    updatedAt: report.updatedAt,
    submittedAt: report.submittedAt,
    project: report.project,
    client: report.client,
    rig: report.rig,
    submittedBy: report.submittedBy,
    approvedBy: report.approvedBy,
    inventoryMovements: report.inventoryMovements.map((movement) => ({
      id: movement.id,
      date: movement.date,
      quantity: safeNumber(movement.quantity),
      ...(canViewFinance ? { totalCost: safeNumber(movement.totalCost) } : {}),
      item: movement.item
    }))
  };
}

export const GET = withCompanyRequest(handleGET);
