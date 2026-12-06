import { isoDay, pickCardRows } from "@/lib/billing/rate-history";
import { Prisma, ProjectContractType } from "@prisma/client";
import { NextResponse, type NextRequest } from "next/server";

import { requireAnyApiPermission, requireApiPermission } from "@/lib/auth/api-guard";
import { shapeMoneyForRole } from "@/lib/cost-visibility-pages";
import { canSeeCosts } from "@/lib/cost-visibility-server";
import { auditActorFromSession, recordAuditLog } from "@/lib/audit";
import {
  NEW_PROJECT_BILLING_REQUIRED,
  parseProjectBillingRateItemsInput,
  replaceProjectBillingRateItems
} from "@/lib/project-billing-rate-card";
import { prisma } from "@/lib/prisma";
import { resolveProjectOperationalStatus, resolveScheduledProjectStatus, scheduledProjectCloseout } from "@/lib/project-status-policy";
import type { ScopedTransactionClient } from "@/lib/db/scoped-prisma";
import { projectRateInputMessage } from "@/lib/cost-input-validation";
import { withCompanyRequest } from "@/lib/db/company-context";

const PROJECT_SETUP_REPORT_TYPE = "PROJECT_SETUP_PROFILE";

const projectListInclude = Prisma.validator<Prisma.ProjectDefaultArgs>()({
  include: {
    client: {
      select: { id: true, name: true }
    },
    assignedRig: {
      select: { id: true, rigCode: true }
    },
    backupRig: {
      select: { id: true, rigCode: true }
    },
    summaryReports: {
      where: { reportType: PROJECT_SETUP_REPORT_TYPE },
      orderBy: [{ reportDate: "desc" }, { updatedAt: "desc" }],
      take: 1,
      select: {
        payloadJson: true
      }
    },
    budgetPlans: {
      where: {
        scopeType: "PROJECT",
        isActive: true
      },
      orderBy: [{ periodStart: "desc" }, { updatedAt: "desc" }],
      take: 1,
      select: {
        amount: true
      }
    },
    billingRateItems: {
      orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
      select: {
        itemCode: true,
        label: true,
        unit: true,
        unitRate: true,
        drillingStageLabel: true,
        depthBandStartM: true,
        depthBandEndM: true,
        sortOrder: true,
        isActive: true,
        effectiveFrom: true,
        effectiveTo: true
      }
    }
  }
});

type ProjectRecordWithSetup = Prisma.ProjectGetPayload<typeof projectListInclude>;

interface ParsedProjectSetupProfile {
  expectedMeters: number | null;
  contractReferenceUrl: string;
  contractReferenceName: string;
  teamMemberIds: string[];
  teamMemberNames: string[];
}

function parseProjectContractType(value: unknown): ProjectContractType {
  if (typeof value !== "string") {
    return ProjectContractType.PER_METER;
  }
  const upper = value.toUpperCase();
  if (upper in ProjectContractType) {
    return ProjectContractType[upper as keyof typeof ProjectContractType];
  }
  return ProjectContractType.PER_METER;
}

async function handleGET(request: NextRequest) {
  const auth = await requireAnyApiPermission(request, ["projects:view", "inventory:view"]);
  if (!auth.ok) {
    return auth.response;
  }

  const fromDate = parseDateOrNull(request.nextUrl.searchParams.get("from"));
  const toDate = parseDateOrNull(request.nextUrl.searchParams.get("to"), true);
  const projectId = nullableFilter(request.nextUrl.searchParams.get("projectId"));
  const clientId = nullableFilter(request.nextUrl.searchParams.get("clientId"));
  const rigId = nullableFilter(request.nextUrl.searchParams.get("rigId"));
  const hasDateFilter = Boolean(fromDate || toDate);
  const hasScopeFilter = Boolean(clientId || rigId || hasDateFilter);

  const projects = await prisma.project.findMany({
    orderBy: { createdAt: "desc" },
    ...projectListInclude
  });

  const mappedProjects = projects.map(mapProjectRecord);

  if (projectId) {
    const scopedProject = mappedProjects.filter((project) => project.id === projectId);
    return NextResponse.json(shapeMoneyForRole({ data: scopedProject }, auth.session.role, auth.costsVisible));
  }

  if (!hasScopeFilter) {
    return NextResponse.json(shapeMoneyForRole({ data: mappedProjects }, auth.session.role, auth.costsVisible));
  }

  const reports = await prisma.drillReport.findMany({
    where: {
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
    },
    select: {
      projectId: true
    }
  });

  const reportProjectIds = new Set(reports.map((report) => report.projectId));
  const filteredProjects = mappedProjects.filter((project) => {
    const matchesClient = !clientId || project.clientId === clientId;
    if (!matchesClient) {
      return false;
    }

    const matchesRig =
      !rigId ||
      project.assignedRigId === rigId ||
      project.backupRigId === rigId ||
      reportProjectIds.has(project.id);
    if (!matchesRig) {
      return false;
    }

    if (hasDateFilter && !reportProjectIds.has(project.id)) {
      return false;
    }

    return true;
  });

  return NextResponse.json(shapeMoneyForRole({ data: filteredProjects }, auth.session.role, auth.costsVisible)); // dec4 §1: rates and contract values hidden with the toggle
}

async function handlePOST(request: NextRequest) {
  const auth = await requireApiPermission(request, "projects:manage");
  if (!auth.ok) {
    return auth.response;
  }

  const body = await request.json().catch(() => null);
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  const clientId = typeof body?.clientId === "string" ? body.clientId : "";
  const location = typeof body?.location === "string" ? body.location.trim() : "";
  const startDate = typeof body?.startDate === "string" ? body.startDate : "";
  const budgetAmount = parsePositiveNumberOrNull(body?.budgetAmount);
  const setupProfile = parseProjectSetupProfileInput(body?.setupProfile);
  const rateInputError = projectRateInputMessage(body);
  if (rateInputError) {
    return NextResponse.json({ message: rateInputError }, { status: 400 });
  }
  const billingRateItemsResult = parseProjectBillingRateItemsInput(body?.billingRateItems);
  const contractType = parseProjectContractType(body?.contractType);
  const meterRate = parseNonNegativeNumber(body?.contractRatePerM);
  const dayRate = parseNonNegativeNumber(body?.contractDayRate);
  const lumpSumValue = parseNonNegativeNumber(body?.contractLumpSumValue);
  const estimatedMeters = parseNonNegativeNumber(body?.estimatedMeters ?? setupProfile.expectedMeters);
  const estimatedDays = parseNonNegativeNumber(body?.estimatedDays);

  if (!name || !clientId || !location || !startDate) {
    return NextResponse.json(
      { message: "name, clientId, location, and startDate are required." },
      { status: 400 }
    );
  }
  if (billingRateItemsResult.error) {
    return NextResponse.json({ message: billingRateItemsResult.error }, { status: 400 });
  }
  if (!billingRateItemsResult.items.some((line) => line.isActive)) {
    return NextResponse.json({ message: NEW_PROJECT_BILLING_REQUIRED }, { status: 400 });
  }

  const parsedStartDate = new Date(startDate);
  const parsedEndDate =
    typeof body?.endDate === "string" && body.endDate ? new Date(body.endDate) : null;

  const created = await prisma.$transaction(async (tx) => {
    const inserted = await tx.project.create({
      data: {
        name,
        clientId,
        location,
        description: typeof body?.description === "string" ? body.description.trim() : null,
        photoUrl: typeof body?.photoUrl === "string" ? body.photoUrl.trim() : null,
        startDate: parsedStartDate,
        endDate: parsedEndDate,
        closedAt: scheduledProjectCloseout(parsedEndDate),
        status: resolveScheduledProjectStatus(parsedStartDate, null),
        contractType,
        contractRatePerM: meterRate,
        contractDayRate: dayRate,
        contractLumpSumValue: lumpSumValue,
        estimatedMeters,
        estimatedDays,
        assignedRigId: typeof body?.assignedRigId === "string" && body.assignedRigId ? body.assignedRigId : null,
        backupRigId: typeof body?.backupRigId === "string" && body.backupRigId ? body.backupRigId : null
      }
    });

    await upsertProjectSetupArtifacts(tx, {
      projectId: inserted.id,
      clientId,
      projectName: inserted.name,
      startDate: inserted.startDate,
      endDate: inserted.endDate,
      actorUserId: auth.session.userId,
      budgetAmount,
      setupProfile
    });
    await replaceProjectBillingRateItems(tx, inserted.id, billingRateItemsResult.items);

    await recordAuditLog({
      db: tx,
      module: "projects",
      entityType: "project",
      entityId: inserted.id,
      action: "create",
      description: `${auth.session.name} created Project ${inserted.name}.`,
      after: projectAuditSnapshot(inserted),
      actor: auditActorFromSession(auth.session)
    });

    return inserted;
  });

  // Sweep L1: the create reply is shaped like the GET (costs OFF for the creator: the "hidden" marker, never the figure).
  return NextResponse.json(
    shapeMoneyForRole({ data: { ...created, status: resolveProjectOperationalStatus(created) } }, auth.session.role, await canSeeCosts(auth.session.role)),
    { status: 201 }
  );
}

function projectAuditSnapshot(project: {
  id: string;
  name: string;
  clientId: string;
  location: string;
  status: string;
  assignedRigId: string | null;
  backupRigId: string | null;
  contractRatePerM: number;
  contractType: string;
  contractDayRate: number;
  contractLumpSumValue: number;
  estimatedMeters: number;
  estimatedDays: number;
}) {
  return {
    id: project.id,
    name: project.name,
    clientId: project.clientId,
    location: project.location,
    status: project.status,
    contractType: project.contractType,
    assignedRigId: project.assignedRigId,
    backupRigId: project.backupRigId,
    contractRatePerM: project.contractRatePerM,
    contractDayRate: project.contractDayRate,
    contractLumpSumValue: project.contractLumpSumValue,
    estimatedMeters: project.estimatedMeters,
    estimatedDays: project.estimatedDays
  };
}

function parseProjectSetupProfileInput(value: unknown): ParsedProjectSetupProfile {
  if (!value || typeof value !== "object") {
    return {
      expectedMeters: null,
      contractReferenceUrl: "",
      contractReferenceName: "",
      teamMemberIds: [],
      teamMemberNames: []
    };
  }

  const payload = value as Record<string, unknown>;
  const expectedMeters = parsePositiveNumberOrNull(payload.expectedMeters);
  const contractReferenceUrl =
    typeof payload.contractReferenceUrl === "string" ? payload.contractReferenceUrl.trim() : "";
  const contractReferenceName =
    typeof payload.contractReferenceName === "string" ? payload.contractReferenceName.trim() : "";
  const teamMemberIds = Array.isArray(payload.teamMemberIds)
    ? Array.from(
        new Set(
          payload.teamMemberIds
            .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
            .filter((entry) => entry.length > 0)
        )
      )
    : [];
  const teamMemberNames = Array.isArray(payload.teamMemberNames)
    ? Array.from(
        new Set(
          payload.teamMemberNames
            .map((entry) => (typeof entry === "string" ? entry.trim() : ""))
            .filter((entry) => entry.length > 0)
        )
      )
    : [];

  return {
    expectedMeters,
    contractReferenceUrl,
    contractReferenceName,
    teamMemberIds,
    teamMemberNames
  };
}

function parsePositiveNumberOrNull(value: unknown) {
  const parsed = Number(value ?? null);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return null;
  }
  return parsed;
}

function parseNonNegativeNumber(value: unknown) {
  const parsed = Number(value ?? 0);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return 0;
  }
  return parsed;
}

function parseProjectSetupProfileFromReport(payloadJson: string | null): ParsedProjectSetupProfile {
  if (!payloadJson) {
    return {
      expectedMeters: null,
      contractReferenceUrl: "",
      contractReferenceName: "",
      teamMemberIds: [],
      teamMemberNames: []
    };
  }

  try {
    const parsed = JSON.parse(payloadJson) as unknown;
    const profile = parseProjectSetupProfileInput(parsed);
    return profile;
  } catch {
    return {
      expectedMeters: null,
      contractReferenceUrl: "",
      contractReferenceName: "",
      teamMemberIds: [],
      teamMemberNames: []
    };
  }
}

function mapProjectRecord(project: ProjectRecordWithSetup) {
  const setupReport = project.summaryReports[0] || null;
  const activeBudget = project.budgetPlans[0] || null;
  const setupProfile = parseProjectSetupProfileFromReport(setupReport?.payloadJson || null);
  return {
    ...project,
    status: resolveProjectOperationalStatus(project),
    setupProfile,
    budgetAmount: activeBudget?.amount || null,
    // Dated rate history: the setup form edits ONE line per item code (the card row); dated lines stay stored and are priced by report date.
    billingRateItems: pickCardRows(project.billingRateItems, new Date().toISOString().slice(0, 10), isoDay(project.startDate)).map(
      ({ effectiveFrom: _from, effectiveTo: _to, ...line }) => line
    )
  };
}

async function upsertProjectSetupArtifacts(
  tx: ScopedTransactionClient,
  options: {
    projectId: string;
    clientId: string;
    projectName: string;
    startDate: Date;
    endDate: Date | null;
    actorUserId: string;
    budgetAmount: number | null;
    setupProfile: ParsedProjectSetupProfile;
  }
) {
  const hasSetupProfileData =
    options.setupProfile.expectedMeters !== null ||
    options.setupProfile.contractReferenceUrl.length > 0 ||
    options.setupProfile.contractReferenceName.length > 0 ||
    options.setupProfile.teamMemberIds.length > 0 ||
    options.setupProfile.teamMemberNames.length > 0;

  const existingSetup = await tx.summaryReport.findFirst({
    where: {
      reportType: PROJECT_SETUP_REPORT_TYPE,
      projectId: options.projectId
    },
    orderBy: [{ reportDate: "desc" }, { updatedAt: "desc" }],
    select: { id: true }
  });
  if (hasSetupProfileData) {
    const payloadJson = JSON.stringify(options.setupProfile);
    if (existingSetup) {
      await tx.summaryReport.update({
        where: { id: existingSetup.id },
        data: {
          reportDate: new Date(),
          payloadJson
        }
      });
    } else {
      await tx.summaryReport.create({
        data: {
          reportDate: new Date(),
          reportType: PROJECT_SETUP_REPORT_TYPE,
          clientId: options.clientId,
          projectId: options.projectId,
          payloadJson,
          generatedById: options.actorUserId
        }
      });
    }
  } else if (existingSetup) {
    await tx.summaryReport.delete({ where: { id: existingSetup.id } });
  }

  if (options.budgetAmount !== null) {
    const existingBudget = await tx.budgetPlan.findFirst({
      where: {
        scopeType: "PROJECT",
        projectId: options.projectId,
        isActive: true
      },
      orderBy: [{ periodStart: "desc" }, { updatedAt: "desc" }],
      select: {
        id: true
      }
    });

    const periodStart = options.startDate;
    const periodEnd =
      options.endDate ||
      new Date(
        Date.UTC(
          options.startDate.getUTCFullYear() + 1,
          options.startDate.getUTCMonth(),
          options.startDate.getUTCDate(),
          23,
          59,
          59,
          999
        )
      );

    if (existingBudget) {
      await tx.budgetPlan.update({
        where: { id: existingBudget.id },
        data: {
          name: `${options.projectName} Budget`,
          amount: options.budgetAmount,
          periodStart,
          periodEnd,
          updatedById: options.actorUserId,
          clientId: options.clientId || null
        }
      });
    } else {
      await tx.budgetPlan.create({
        data: {
          scopeType: "PROJECT",
          name: `${options.projectName} Budget`,
          amount: options.budgetAmount,
          periodStart,
          periodEnd,
          isActive: true,
          clientId: options.clientId || null,
          projectId: options.projectId,
          createdById: options.actorUserId,
          updatedById: options.actorUserId
        }
      });
    }
  }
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

function nullableFilter(value: string | null) {
  return value && value !== "all" ? value : null;
}

export const GET = withCompanyRequest(handleGET);
export const POST = withCompanyRequest(handlePOST);
