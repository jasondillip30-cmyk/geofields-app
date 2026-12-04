import type { Prisma } from "@prisma/client";
import { NextResponse, type NextRequest } from "next/server";

import { ADMIN_SETTINGS_AUDIT_MODULE } from "@/lib/app-settings/write";
import { requireApiPermission } from "@/lib/auth/api-guard";
import { parseAuditJson } from "@/lib/audit";
import { canViewIndividualPay, redactAuditValueForViewer } from "@/lib/pay-visibility";
import { redactCostFields } from "@/lib/cost-visibility";
import { canSeeCosts } from "@/lib/cost-visibility-server";
import { prisma } from "@/lib/prisma";
import { withCompanyRequest } from "@/lib/db/company-context";

const RESTRICTED_AUDIT_ENTITY_TYPES = ["project_labor_entry", "project_operating_cost"] as const;
const RESTRICTED_AUDIT_MODULES = ["employees"] as const;

async function handleGET(request: NextRequest) {
  const auth = await requireApiPermission(request, "reports:view");
  if (!auth.ok) {
    return auth.response;
  }

  const from = parseDateOrNull(request.nextUrl.searchParams.get("from"));
  const to = parseDateOrNull(request.nextUrl.searchParams.get("to"), true);
  const userId = nullable(request.nextUrl.searchParams.get("userId"));
  const moduleName = nullable(request.nextUrl.searchParams.get("module"));
  const action = nullable(request.nextUrl.searchParams.get("action"));
  const entityType = nullable(request.nextUrl.searchParams.get("entityType"));
  const entityId = nullable(request.nextUrl.searchParams.get("entityId"));
  const limit = parseLimit(request.nextUrl.searchParams.get("limit"));

  // A6 + Sentinel L1: roles without pay access (Office) never receive pay or employee-access
  // history rows. Remaining rows are still redacted below.
  const restrictedView = !canViewIndividualPay(auth.session.role);
  // GF-6 Q4: Admin Settings history is Admin only, in the activity log too.
  const hiddenRows: Prisma.AuditLogWhereInput[] = [
    ...(restrictedView
      ? [
          { entityType: { in: [...RESTRICTED_AUDIT_ENTITY_TYPES] } },
          { module: { in: [...RESTRICTED_AUDIT_MODULES] } }
        ]
      : []),
    ...(auth.session.role !== "ADMIN" ? [{ module: ADMIN_SETTINGS_AUDIT_MODULE }] : [])
  ];
  const where: Prisma.AuditLogWhereInput = {
    ...(hiddenRows.length > 0 ? { NOT: hiddenRows } : {}),
    ...(userId ? { actorId: userId } : {}),
    ...(moduleName ? { module: moduleName } : {}),
    ...(action ? { action } : {}),
    ...(entityType ? { entityType } : {}),
    ...(entityId ? { entityId } : {}),
    ...(from || to
      ? {
          createdAt: {
            ...(from ? { gte: from } : {}),
            ...(to ? { lte: to } : {})
          }
        }
      : {})
  };

  const [logs, users] = await Promise.all([
    prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit,
      include: {
        actor: {
          select: {
            id: true,
            fullName: true,
            role: true
          }
        }
      }
    }),
    prisma.user.findMany({
      orderBy: { fullName: "asc" },
      select: {
        id: true,
        fullName: true,
        role: true
      }
    })
  ]);

  // Scout F2 + dec4 §1: cost figures (billable amounts, rates, contract values, revenue, margin) only for roles the cost toggle allows.
  const seeCosts = await canSeeCosts(auth.session.role);
  return NextResponse.json({
    data: logs.map((entry) => ({
      id: entry.id,
      module: entry.module,
      entityType: entry.entityType,
      entityId: entry.entityId,
      action: entry.action,
      description: entry.description,
      // Pay values stay out of the activity log for roles without pay access (A6).
      beforeValue: redactCostFields(redactAuditValueForViewer(entry, parseAuditJson(entry.beforeValueJson), auth.session.role), seeCosts),
      afterValue: redactCostFields(redactAuditValueForViewer(entry, parseAuditJson(entry.afterValueJson), auth.session.role), seeCosts),
      actorId: entry.actorId,
      actorName: entry.actor?.fullName || entry.actorName,
      actorRole: entry.actor?.role || entry.actorRole,
      createdAt: entry.createdAt
    })),
    filterOptions: {
      users: users.map((user) => ({
        id: user.id,
        name: user.fullName,
        role: user.role
      }))
    }
  });
}

// Sentinel L1: there is no client write endpoint. Audit rows are written only by server-side
// workflows through recordAuditLog, so a signed-in user cannot forge activity history.

function nullable(value: string | null) {
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed !== "all" ? trimmed : null;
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

function parseLimit(value: string | null) {
  const parsed = Number(value || 200);
  if (Number.isNaN(parsed)) {
    return 200;
  }
  return Math.min(500, Math.max(1, Math.round(parsed)));
}

export const GET = withCompanyRequest(handleGET);
