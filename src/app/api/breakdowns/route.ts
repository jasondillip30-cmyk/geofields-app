import { ProjectStatus, RigStatus, UrgencyLevel, type Prisma } from "@prisma/client";
import { NextResponse, type NextRequest } from "next/server";

import { requireAnyApiPermission, requireApiPermission } from "@/lib/auth/api-guard";
import { auditActorFromSession, recordAuditLog } from "@/lib/audit";
import { isBreakdownOpenStatus, normalizeBreakdownStatus } from "@/lib/breakdown-lifecycle";
import { parseDateOrNull } from "@/lib/inventory-server";
import { andWhere, cursorFromRow, keysetWhere, listPagingMeta, parseListPaging, prismaPageArgs, sliceListPage, windowedDateFilter } from "@/lib/list-paging";
import { prisma } from "@/lib/prisma";
import { resolveProjectOperationalStatus, unclosedProjectWhere } from "@/lib/project-status-policy";
import { withCompanyRequest } from "@/lib/db/company-context";

function parseSeverity(value: unknown): UrgencyLevel {
  if (typeof value !== "string") {
    return UrgencyLevel.MEDIUM;
  }

  const upper = value.toUpperCase();
  if (upper in UrgencyLevel) {
    return UrgencyLevel[upper as keyof typeof UrgencyLevel];
  }
  return UrgencyLevel.MEDIUM;
}

async function handleGET(request: NextRequest) {
  const auth = await requireAnyApiPermission(request, ["breakdowns:view", "inventory:view"]);
  if (!auth.ok) {
    return auth.response;
  }

  const projectId = normalizeNullableId(request.nextUrl.searchParams.get("projectId"));
  const rigId = normalizeNullableId(request.nextUrl.searchParams.get("rigId"));
  const statusFilter = parseStatusFilter(request.nextUrl.searchParams.get("status"));
  const search = request.nextUrl.searchParams;
  const parsedPaging = parseListPaging(search, { hasExplicitRange: search.has("from") || search.has("to") });
  if (!parsedPaging.ok) {
    return NextResponse.json({ message: parsedPaging.message }, { status: 400 });
  }
  const { paging } = parsedPaging;
  const where: Prisma.BreakdownReportWhereInput = {
    ...(projectId ? { projectId } : {}),
    ...(rigId ? { rigId } : {})
  };
  if (paging) {
    const from = parseDateOrNull(search.get("from"));
    const to = parseDateOrNull(search.get("to"), true);
    const range = from || to ? { gte: from ?? undefined, lte: to ?? undefined } : null;
    const createdAt = windowedDateFilter(statusFilter === "OPEN" ? null : paging, range);

    if (statusFilter !== "all" || paging.windowFrom) {
      // Same lifecycle as normalizeBreakdownStatus; every writer stores these exact values (case-insensitive for legacy rows).
      const resolved = { status: { in: ["RESOLVED", "COMPLETED", "CLOSED"], mode: "insensitive" as const } };
      if (statusFilter === "RESOLVED") where.status = resolved.status;
      if (statusFilter === "OPEN") where.NOT = resolved;
      if (createdAt && paging.windowFrom && statusFilter === "all") {
        // Open breakdowns older than the window still need action, so they stay in the list.
        where.OR = [{ createdAt }, { NOT: resolved }];
      }
    }
    if (createdAt && !where.OR) where.createdAt = createdAt;
  }

  const listWhere = andWhere(where, keysetWhere(paging?.cursor ?? null, ["createdAt"]));
  const [records, countRows] = await Promise.all([
    prisma.breakdownReport.findMany({
    where: listWhere,
    orderBy: paging ? [{ createdAt: "desc" }, { id: "desc" }] : { createdAt: "desc" },
    ...(paging ? prismaPageArgs(paging) : {}),
    include: {
      client: { select: { name: true } },
      project: { select: { id: true, name: true, status: true } },
      rig: { select: { id: true, rigCode: true, status: true } },
      reportedBy: { select: { fullName: true, role: true } }
    }
  }),
    prisma.breakdownReport.findMany({
      where,
      select: { status: true, severity: true, projectId: true, rigId: true, downtimeHours: true }
    })
  ]);

  const page = paging
    ? sliceListPage(records, paging.limit, (row) => cursorFromRow(row, [row.createdAt], paging.direction))
    : { rows: records, nextCursor: null };
  const filtered = page.rows
    .map((record) => ({
      ...record,
      status: normalizeBreakdownStatus(record.status)
    }))
    .filter((record) => {
      if (paging || statusFilter === "all") {
        return true;
      }
      return record.status === statusFilter;
    });

  return NextResponse.json({
    data: filtered,
    counts: breakdownCounts(countRows),
    ...(paging ? { paging: listPagingMeta(paging, page.nextCursor) } : {})
  });
}

async function handlePOST(request: NextRequest) {
  const auth = await requireApiPermission(request, "breakdowns:submit");
  if (!auth.ok) {
    return auth.response;
  }

  const body = await request.json().catch(() => null);
  const projectId = typeof body?.projectId === "string" ? body.projectId : "";
  const selectedRigId = typeof body?.rigId === "string" ? body.rigId : "";
  const title = typeof body?.title === "string" ? body.title.trim() : "";
  const description =
    typeof body?.description === "string" ? body.description.trim() : "";
  const downtimeRaw = Number(body?.downtimeHours ?? 0);
  const downtimeHours = Number.isFinite(downtimeRaw) && downtimeRaw > 0 ? downtimeRaw : 0;

  if (!projectId || !title) {
    return NextResponse.json(
      { message: "projectId and title are required." },
      { status: 400 }
    );
  }

  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: {
      id: true,
      clientId: true,
      assignedRigId: true,
      backupRigId: true,
      endDate: true,
      closedAt: true,
      status: true
    }
  });

  if (!project) {
    return NextResponse.json({ message: "Project not found." }, { status: 404 });
  }
  if (resolveProjectOperationalStatus(project) === "COMPLETED") {
    return NextResponse.json({ message: "This project is closed to new breakdown reports." }, { status: 400 });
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
  if (selectedRigId && !allowedRigIds.includes(selectedRigId)) {
    return NextResponse.json(
      { message: "Selected rig is not assigned to this project. Choose one of the project rigs." },
      { status: 400 }
    );
  }
  const rigId = selectedRigId || project.assignedRigId || project.backupRigId;
  if (!rigId) {
    return NextResponse.json(
      { message: "This project has no assigned rig. Assign a rig to the project first." },
      { status: 400 }
    );
  }

  const created = await prisma.$transaction(async (tx) => {
    const createdRecord = await tx.breakdownReport.create({
      data: {
        projectId: project.id,
        clientId: project.clientId,
        rigId,
        reportedById: auth.session.userId,
        title,
        description: description || title,
        severity: parseSeverity(body?.severity),
        downtimeHours,
        status: "OPEN",
        photoUrls: typeof body?.photoUrls === "string" ? body.photoUrls : null
      }
    });

    if (project.status !== ProjectStatus.COMPLETED && project.status !== ProjectStatus.ON_HOLD) {
      await tx.project.updateMany({
        where: { id: project.id, status: project.status, ...unclosedProjectWhere() },
        data: {
          status: ProjectStatus.ON_HOLD
        }
      });
    }

    await tx.rig.update({
      where: { id: rigId },
      data: {
        status: RigStatus.BREAKDOWN
      }
    });

    await recordAuditLog({
      db: tx,
      module: "breakdowns",
      entityType: "breakdown_report",
      entityId: createdRecord.id,
      action: "create",
      description: `${auth.session.name} reported breakdown "${title}".`,
      after: {
        breakdownId: createdRecord.id,
        projectId: project.id,
        rigId,
        status: "OPEN",
        projectStatusApplied: project.status === ProjectStatus.COMPLETED ? null : "ON_HOLD",
        rigStatusApplied: "BREAKDOWN"
      },
      actor: auditActorFromSession(auth.session)
    });

    return createdRecord;
  });

  return NextResponse.json(
    {
      data: {
        ...created,
        status: "OPEN"
      }
    },
    { status: 201 }
  );
}

function normalizeNullableId(value: string | null) {
  if (!value || value === "all") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseStatusFilter(value: string | null): "OPEN" | "RESOLVED" | "all" {
  if (!value || value === "all") {
    return "all";
  }
  const normalized = value.trim().toUpperCase();
  if (
    normalized === "OPEN" ||
    normalized === "SUBMITTED" ||
    normalized === "IN_PROGRESS" ||
    normalized === "UNDER_REVIEW"
  ) {
    return "OPEN";
  }
  if (normalized === "RESOLVED" || normalized === "COMPLETED" || normalized === "CLOSED") {
    return "RESOLVED";
  }
  return "all";
}

function breakdownCounts(
  rows: Array<{ status: string | null; severity: string | null; projectId: string | null; rigId: string | null; downtimeHours: number | null }>
) {
  const byRig: Record<string, { total: number; open: number; critical: number; downtimeHours: number }> = {};
  let open = 0;
  let resolved = 0;
  let criticalOpen = 0;
  let downtimeHours = 0;
  const blocked = new Set<string>();
  for (const row of rows) {
    const isOpen = isBreakdownOpenStatus(row.status);
    const hours = row.downtimeHours || 0;
    downtimeHours += hours;
    if (isOpen) {
      open += 1;
      if (row.projectId) blocked.add(row.projectId);
      if (row.severity === "CRITICAL") criticalOpen += 1;
    } else {
      resolved += 1;
    }
    const key = row.rigId || "unassigned";
    const bucket = byRig[key] || { total: 0, open: 0, critical: 0, downtimeHours: 0 };
    bucket.total += 1;
    if (isOpen) bucket.open += 1;
    if (row.severity === "CRITICAL") bucket.critical += 1;
    bucket.downtimeHours += hours;
    byRig[key] = bucket;
  }
  return { total: rows.length, open, resolved, criticalOpen, blockedProjects: blocked.size, downtimeHours, byRig };
}

export const GET = withCompanyRequest(handleGET);
export const POST = withCompanyRequest(handlePOST);
