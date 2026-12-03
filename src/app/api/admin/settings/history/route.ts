import { NextResponse, type NextRequest } from "next/server";

import { isAppSettingKey } from "@/lib/app-settings/registry";
import { ADMIN_SETTINGS_AUDIT_MODULE } from "@/lib/app-settings/write";
import { parseAuditJson } from "@/lib/audit";
import { requireApiPermission } from "@/lib/auth/api-guard";
import { prisma } from "@/lib/prisma";
import { withCompanyRequest } from "@/lib/db/company-context";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// GF-6 Q4: settings history is Admin only.
async function handleGET(request: NextRequest) {
  const auth = await requireApiPermission(request, "settings:manage");
  if (!auth.ok) return auth.response;

  const key = request.nextUrl.searchParams.get("key");
  if (key !== null && !isAppSettingKey(key)) {
    return NextResponse.json({ message: "Unknown setting." }, { status: 404 });
  }
  const rawLimit = Number(request.nextUrl.searchParams.get("limit") || 20);
  const limit = Number.isFinite(rawLimit) ? Math.min(100, Math.max(1, Math.round(rawLimit))) : 20;

  const rows = await prisma.auditLog.findMany({
    where: { module: ADMIN_SETTINGS_AUDIT_MODULE, ...(key ? { entityId: key } : {}) },
    orderBy: { createdAt: "desc" },
    take: limit,
    include: { actor: { select: { fullName: true, role: true } } }
  });

  return NextResponse.json(
    {
      data: rows.map((row) => {
        const before = parseAuditJson(row.beforeValueJson) as { value?: unknown } | null;
        const after = parseAuditJson(row.afterValueJson) as { value?: unknown; reason?: unknown } | null;
        return {
          id: row.id,
          key: row.entityId,
          from: typeof before?.value === "boolean" ? before.value : null,
          to: typeof after?.value === "boolean" ? after.value : null,
          reason: typeof after?.reason === "string" ? after.reason : null,
          actorName: row.actor?.fullName || row.actorName,
          actorRole: row.actor?.role || row.actorRole,
          createdAt: row.createdAt
        };
      })
    },
    { headers: { "Cache-Control": "private, no-store" } }
  );
}

export const GET = withCompanyRequest(handleGET);
