import { Prisma } from "@prisma/client";
import { NextResponse, type NextRequest } from "next/server";

import { requireApiPermission } from "@/lib/auth/api-guard";
import { shapeMoneyForRole } from "@/lib/cost-visibility-pages";
import { canSeeCosts } from "@/lib/cost-visibility-server";
import { canUseElevatedDrillingEdit } from "@/lib/auth/approval-policy";
import { auditActorFromSession, recordAuditLog } from "@/lib/audit";
import { parseSetupHours, parseStandbyHours, withoutDerivedOperationalLines, priceReportWithOperationalHours, reviewFlagsToStore } from "@/lib/billing/operational-lines";
import { reportRateSelect, unpricedFlags } from "@/lib/billing/report-billable";
import {
  parseDrillReportBillableLinesInput,
  replaceDrillReportBillableLines,
  validateDrillReportBillableLinesForProject
} from "@/lib/drill-report-billable-lines";
import {
  DrillReportConsumablesValidationError,
  parseDrillReportConsumablesUsedInput,
  hasPostedDrillReportConsumables,
  stageDrillReportConsumables
} from "@/lib/drill-report-consumables";
import {
  normalizeDelayReasonNote,
  parseDelayReasonCategory,
  validateDelayReasonInput
} from "@/lib/drill-report-delay-reasons";
import { evaluateDrillReportHoleContinuity } from "@/lib/drill-report-continuity";
import { parseDrillingShift } from "@/lib/drilling-shifts";
import { DUPLICATE_PLOD_MESSAGE, emptyPlodMessage } from "@/lib/plod-guards";
import { findDuplicatePlodId } from "@/lib/plod-guards-server";
import { prisma } from "@/lib/prisma";
import { assertActiveProjectForDrilling, ProjectClosedForDrillingError } from "@/lib/project-drilling-guard";
import { resolveProjectOperationalStatus } from "@/lib/project-status-policy";
import { drillReportMoneyInputMessage } from "@/lib/cost-input-validation";
import { withCompanyRequest } from "@/lib/db/company-context";

const reportInclude = {
  client: { select: { id: true, name: true } },
  project: { select: { id: true, name: true, status: true } },
  rig: { select: { id: true, rigCode: true, status: true } },
  submittedBy: { select: { id: true, fullName: true } },
  approvedBy: { select: { id: true, fullName: true } },
  billableLines: {
    orderBy: { itemCode: "asc" },
    select: {
      itemCode: true,
      unit: true,
      quantity: true
    }
  },
  inventoryUsageRequests: {
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      status: true,
      quantity: true,
      reason: true,
      approvedMovementId: true,
      createdAt: true,
      decidedAt: true,
      item: {
        select: {
          id: true,
          name: true,
          sku: true
        }
      }
    }
  },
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
      },
      expense: {
        select: {
          id: true,
          amount: true,
          approvalStatus: true
        }
      }
    }
  }
} as const;

async function handlePATCH(
  request: NextRequest,
  { params }: { params: Promise<{ reportId: string }> }
) {
  const auth = await requireApiPermission(request, "drilling:submit");
  if (!auth.ok) {
    return auth.response;
  }

  const { reportId } = await params;
  const body = await request.json().catch(() => null);

  const moneyInputError = drillReportMoneyInputMessage(body);
  if (moneyInputError) {
    return NextResponse.json({ message: moneyInputError }, { status: 400 });
  }
  const date = typeof body?.date === "string" ? body.date : "";
  const shift = parseDrillingShift(body?.shift);
  if (shift.error) return NextResponse.json({ message: shift.error }, { status: 400 });
  const projectId = typeof body?.projectId === "string" ? body.projectId : "";
  const rigId = typeof body?.rigId === "string" ? body.rigId : "";
  const holeNumber = typeof body?.holeNumber === "string" ? body.holeNumber.trim() : "";
  const areaLocation = typeof body?.areaLocation === "string" ? body.areaLocation.trim() : "";
  const delayHours = toNumber(body?.delayHours);
  const hasLeadOperatorNameField = Boolean(
    body && typeof body === "object" && Object.prototype.hasOwnProperty.call(body, "leadOperatorName")
  );
  const hasAssistantCountField = Boolean(
    body && typeof body === "object" && Object.prototype.hasOwnProperty.call(body, "assistantCount")
  );
  const leadOperatorNameInput = normalizeOptionalText(body?.leadOperatorName);
  const assistantCountInput = parseAssistantCount(body?.assistantCount);
  const fallbackOperatorCrew = normalizeOptionalText(body?.operatorCrew);
  const holeContinuityOverrideReason = normalizeOptionalText(body?.holeContinuityOverrideReason);
  const delayReasonCategory = parseDelayReasonCategory(body?.delayReasonCategory);
  const delayReasonNote = normalizeDelayReasonNote(body?.delayReasonNote);
  const hasBillableLinesField = Boolean(
    body && typeof body === "object" && Object.prototype.hasOwnProperty.call(body, "billableLines")
  );
  const hasConsumablesUsedField = Boolean(
    body && typeof body === "object" && Object.prototype.hasOwnProperty.call(body, "consumablesUsed")
  );
  const billableLinesResult = parseDrillReportBillableLinesInput(
    hasBillableLinesField ? (body as Record<string, unknown>).billableLines : undefined
  );
  const consumablesUsedResult = parseDrillReportConsumablesUsedInput(
    hasConsumablesUsedField ? (body as Record<string, unknown>).consumablesUsed : undefined
  );

  if (!date || !projectId || !rigId || !holeNumber || !areaLocation) {
    return NextResponse.json(
      { message: "date, projectId, rigId, holeNumber, and areaLocation are required." },
      { status: 400 }
    );
  }

  const existing = await prisma.drillReport.findUnique({
    where: { id: reportId },
    include: reportInclude
  });
  if (!existing) {
    return NextResponse.json({ message: "Drilling report not found." }, { status: 404 });
  }

  const isOwner = existing.submittedById === auth.session.userId;
  if (!canUseElevatedDrillingEdit(auth.session.role) && !isOwner) {
    return NextResponse.json(
      { message: "You can only edit drilling reports that you created." },
      { status: 403 }
    );
  }
  if (existing.approvalStatus === "APPROVED") {
    return NextResponse.json({ message: "A Manager or Admin must reopen an approved report before it can be edited." }, { status: 409 });
  }
  const setupHoursInput = parseSetupHours(body?.setupHours, existing.setupHours);
  if (setupHoursInput.error) {
    return NextResponse.json({ message: setupHoursInput.error }, { status: 400 });
  }
  const setupHours = setupHoursInput.value;
  // F-SS4/F-SS6: blank = 0, negative or not a number = 400. F-SS8: omitted = unchanged, the same as set-up hours (an old client or a partial PATCH never resets standby to 0).
  const standbyInput = parseStandbyHours(body?.standbyHours, existing.standbyHours);
  if (standbyInput.error) {
    return NextResponse.json({ message: standbyInput.error }, { status: 400 });
  }
  const standbyHours = standbyInput.value;

  // Scout F-RA9 / F-RA10: an edit cannot empty a plod or move it onto another plod's date + shift + hole.
  const emptyMessage = emptyPlodMessage({
    metres: toNumber(body?.totalMetersDrilled) > 0 ? toNumber(body?.totalMetersDrilled) : Math.max(0, toNumber(body?.toMeter) - toNumber(body?.fromMeter)),
    workHours: toNumber(body?.workHours), standbyHours, delayHours
  });
  if (emptyMessage) return NextResponse.json({ message: emptyMessage }, { status: 400 });
  const existingReportId = await findDuplicatePlodId({ projectId, holeNumber, date, shift: shift.value ?? existing.shift, excludeReportId: reportId });
  if (existingReportId) return NextResponse.json({ message: DUPLICATE_PLOD_MESSAGE, existingReportId }, { status: 409 });
  const pendingConsumables = hasConsumablesUsedField
    ? consumablesUsedResult
    : parseDrillReportConsumablesUsedInput(existing.pendingConsumables ?? undefined);
  if (pendingConsumables.error) {
    return NextResponse.json({ message: pendingConsumables.error }, { status: 400 });
  }

  const [project, rig, activeRateItems] = await Promise.all([
    prisma.project.findUnique({
      where: { id: projectId },
      select: {
        id: true,
        clientId: true,
        status: true,
        endDate: true,
        closedAt: true,
        startDate: true,
        contractRatePerM: true,
        assignedRigId: true,
        backupRigId: true
      }
    }),
    prisma.rig.findUnique({
      where: { id: rigId },
      select: { id: true, status: true }
    }),
    prisma.projectBillingRateItem.findMany({
      where: {
        projectId,
        isActive: true
      },
      select: reportRateSelect
    })
  ]);

  if (!project) {
    return NextResponse.json({ message: "Project not found." }, { status: 404 });
  }
  if (resolveProjectOperationalStatus(project) !== "ACTIVE") {
    return NextResponse.json({ message: "Only ACTIVE projects can receive daily drilling reports." }, { status: 400 });
  }
  const allowedRigIds = [project.assignedRigId, project.backupRigId].filter(
    (value): value is string => Boolean(value)
  );
  if (allowedRigIds.length === 0) {
    return NextResponse.json(
      { message: "This project has no assigned rig. Assign a rig to the project first." },
      { status: 400 }
    );
  }
  if (!allowedRigIds.includes(rigId)) {
    return NextResponse.json(
      { message: "Selected rig is not assigned to this project. Choose one of the project rigs." },
      { status: 400 }
    );
  }

  if (!rig) {
    return NextResponse.json({ message: "Rig not found." }, { status: 404 });
  }
  if (rig.status !== "ACTIVE") {
    return NextResponse.json({ message: "Only ACTIVE rigs can be used for daily drilling reports." }, { status: 400 });
  }
  if (billableLinesResult.error) {
    return NextResponse.json({ message: billableLinesResult.error }, { status: 400 });
  }
  if (consumablesUsedResult.error) {
    return NextResponse.json({ message: consumablesUsedResult.error }, { status: 400 });
  }
  const leadOperatorName = hasLeadOperatorNameField ? leadOperatorNameInput : existing.leadOperatorName;
  const assistantCount = hasAssistantCountField ? assistantCountInput : existing.assistantCount;
  const operatorCrew = buildOperatorCrewSummary({
    leadOperatorName,
    assistantCount,
    fallbackOperatorCrew: fallbackOperatorCrew ?? existing.operatorCrew
  });

  const fromMeter = toNumber(body?.fromMeter);
  const toMeter = toNumber(body?.toMeter);
  const continuity = await evaluateDrillReportHoleContinuity(prisma, {
    projectId,
    holeNumber,
    fromMeter,
    excludeReportId: reportId
  });
  if (continuity.overrideRequired && !holeContinuityOverrideReason) {
    return NextResponse.json(
      { message: continuity.message || "Add a short reason to continue with a different starting depth." },
      { status: 400 }
    );
  }
  const delayReasonValidation = validateDelayReasonInput({
    delayHours,
    delayReasonCategory,
    delayReasonNote
  });
  if (delayReasonValidation.error) {
    return NextResponse.json({ message: delayReasonValidation.error }, { status: 400 });
  }
  const validatedBillableLinesResult = hasBillableLinesField
    ? await validateDrillReportBillableLinesForProject(prisma, projectId, withoutDerivedOperationalLines(billableLinesResult.lines, { setupHours, standbyHours }), {
        holeNumber,
        fromMeter,
        toMeter,
        reportDate: date,
        projectStart: project.startDate
      })
    : { lines: withoutDerivedOperationalLines(existing.billableLines, { setupHours: existing.setupHours, standbyHours: existing.standbyHours }), error: null };
  if (validatedBillableLinesResult.error) {
    return NextResponse.json({ message: validatedBillableLinesResult.error }, { status: 400 });
  }

  const totalMetersFromInput = toNumber(body?.totalMetersDrilled);
  const totalMetersDrilled = totalMetersFromInput > 0 ? totalMetersFromInput : Math.max(0, toMeter - fromMeter);
  const reportDate = new Date(date);
  // Wave 2 live pricing: the rate lines in force on the (new) report date, recomputed because the report itself is being edited.
  // A PATCH that omits billableLines keeps the stored lines and prices those (it no longer falls back to the contract rate).
  const pricing = priceReportWithOperationalHours({
    reportDate, projectStart: project.startDate, lines: validatedBillableLinesResult.lines, rates: activeRateItems,
    metres: totalMetersDrilled, contractRatePerM: project.contractRatePerM,
    hours: { setupHours, standbyHours },
    rigMoves: Math.round(toNumber(body?.rigMoves))
  });
  const billableAmount = Number(pricing.amount);
  let updated: Awaited<ReturnType<typeof prisma.drillReport.findUniqueOrThrow>>;
  try {
    updated = await prisma.$transaction(async (tx) => {
      await assertActiveProjectForDrilling(tx, projectId);
      if (await hasPostedDrillReportConsumables(tx, reportId)) {
        throw new DrillReportConsumablesValidationError("This report already has posted consumables. Correct those inventory records before resubmitting.");
      }
      const staged = await stageDrillReportConsumables(tx, projectId, pendingConsumables.lines);
      const nextBase = await tx.drillReport.update({
        where: { id: reportId, updatedAt: existing.updatedAt, approvalStatus: existing.approvalStatus },
        data: {
          date: reportDate,
          shift: shift.value,
        clientId: project.clientId,
        projectId,
        rigId,
        approvalStatus: "SUBMITTED",
        submittedAt: new Date(),
        approvedById: null,
        approvedAt: null,
        pendingConsumables: staged,
        rejectionReason: null,
        holeNumber,
        areaLocation,
        fromMeter,
        toMeter,
        totalMetersDrilled,
        workHours: toNumber(body?.workHours),
        rigMoves: Math.round(toNumber(body?.rigMoves)),
        standbyHours,
        setupHours,
        delayHours,
        delayReasonCategory: delayReasonValidation.delayReasonCategory,
        delayReasonNote: delayReasonValidation.delayReasonNote,
        holeContinuityOverrideReason: continuity.isBroken ? holeContinuityOverrideReason : null,
        comments: typeof body?.comments === "string" ? body.comments.trim() : null,
        leadOperatorName,
        assistantCount,
        operatorCrew,
        billableAmount,
        billingReview: reviewFlagsToStore(unpricedFlags(pricing)) ?? Prisma.DbNull
        }
      });
      // Always replace from the priced lines. Skipping when pricing.lines is empty left a stale SETUP_HOURS
      // row after a PATCH that zeroed the hours (F-SS8: blank set-up hours = 0 must drop the derived line).
      await replaceDrillReportBillableLines(tx, nextBase.id, pricing.lines);
      const next = await tx.drillReport.findUniqueOrThrow({
        where: { id: nextBase.id },
        include: reportInclude
      });

      await recordAuditLog({
        db: tx,
        module: "drilling_reports",
        entityType: "drilling_report",
        entityId: reportId,
        action: "edit",
        description: `${auth.session.name} edited Drilling Report ${reportId}.`,
        before: reportAuditSnapshot(existing),
        after: { ...reportAuditSnapshot(next), billableBasis: pricing.basis, unpriced: unpricedFlags(pricing) },
        actor: auditActorFromSession(auth.session)
      });

      return next;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2025") {
      return NextResponse.json({ message: "The report changed. Refresh before submitting it again." }, { status: 409 });
    }
    if (error instanceof DrillReportConsumablesValidationError || error instanceof ProjectClosedForDrillingError) {
      return NextResponse.json({ message: error.message }, { status: 400 });
    }
    throw error;
  }

  return NextResponse.json(shapeMoneyForRole({ data: { ...updated, unpriced: unpricedFlags(pricing) } }, auth.session.role, await canSeeCosts(auth.session.role))); // dec4 §1 cost toggle
}

function toNumber(value: unknown) {
  const numeric = Number(value ?? 0);
  return Number.isNaN(numeric) ? 0 : numeric;
}

function parseAssistantCount(value: unknown) {
  const parsed = Math.round(toNumber(value));
  if (!Number.isFinite(parsed) || parsed < 0) {
    return 0;
  }
  return parsed;
}

function normalizeOptionalText(value: unknown) {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function buildOperatorCrewSummary({
  leadOperatorName,
  assistantCount,
  fallbackOperatorCrew
}: {
  leadOperatorName: string | null;
  assistantCount: number;
  fallbackOperatorCrew: string | null;
}) {
  if (leadOperatorName && assistantCount > 0) {
    return `${leadOperatorName} + ${assistantCount} assistant${assistantCount === 1 ? "" : "s"}`;
  }
  if (leadOperatorName) {
    return leadOperatorName;
  }
  if (assistantCount > 0) {
    return `${assistantCount} assistant${assistantCount === 1 ? "" : "s"}`;
  }
  return fallbackOperatorCrew;
}

function roundCurrency(value: number) {
  return Math.round(value * 100) / 100;
}

function reportAuditSnapshot(report: {
  id: string;
  date: Date;
  shift: string | null;
  projectId: string;
  rigId: string;
  clientId: string;
  totalMetersDrilled: number;
  billableAmount: number;
  approvalStatus: string;
  submittedAt: Date | null;
  approvedAt: Date | null;
  rejectionReason: string | null;
  delayReasonCategory: string | null;
  delayReasonNote: string | null;
  holeContinuityOverrideReason: string | null;
  leadOperatorName: string | null;
  assistantCount: number;
}) {
  return {
    id: report.id,
    date: report.date,
    shift: report.shift,
    projectId: report.projectId,
    rigId: report.rigId,
    clientId: report.clientId,
    totalMetersDrilled: report.totalMetersDrilled,
    billableAmount: report.billableAmount,
    approvalStatus: report.approvalStatus,
    submittedAt: report.submittedAt,
    approvedAt: report.approvedAt,
    rejectionReason: report.rejectionReason,
    delayReasonCategory: report.delayReasonCategory,
    delayReasonNote: report.delayReasonNote,
    holeContinuityOverrideReason: report.holeContinuityOverrideReason,
    leadOperatorName: report.leadOperatorName,
    assistantCount: report.assistantCount
  };
}

export const PATCH = withCompanyRequest(handlePATCH);
