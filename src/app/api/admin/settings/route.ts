import { NextResponse, type NextRequest } from "next/server";

import { getWorkflowSettingsState, WorkflowSettingsUnavailableError } from "@/lib/app-settings/read";
import { APP_SETTINGS } from "@/lib/app-settings/registry";
import { requireApiPermission } from "@/lib/auth/api-guard";
import { prisma } from "@/lib/prisma";
import { withCompanyRequest } from "@/lib/db/company-context";
import { ACTIVE_MEMBER_WHERE } from "@/lib/auth/member-rules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "private, no-store" };

// GF-6: Admin only (settings:manage; role and active status re-checked in the database).
async function handleGET(request: NextRequest) {
  const auth = await requireApiPermission(request, "settings:manage");
  if (!auth.ok) return auth.response;

  let state;
  try {
    state = await getWorkflowSettingsState();
  } catch (error) {
    if (!(error instanceof WorkflowSettingsUnavailableError)) throw error;
    return NextResponse.json({ message: "Settings could not be loaded. Try again." }, { status: 503, headers: NO_STORE });
  }

  const updaterIds = [...new Set(Object.values(state.entries).map((entry) => entry.updatedById).filter(Boolean))] as string[];
  const [updaters, activeOffice, activeManagers] = await Promise.all([
    updaterIds.length
      ? prisma.user.findMany({ where: { id: { in: updaterIds } }, select: { id: true, fullName: true } })
      : Promise.resolve([]),
    prisma.user.count({ where: { role: "OFFICE", ...ACTIVE_MEMBER_WHERE } }),
    prisma.user.count({ where: { role: "MANAGER", ...ACTIVE_MEMBER_WHERE } })
  ]);
  const nameById = new Map(updaters.map((user) => [user.id, user.fullName]));

  return NextResponse.json(
    {
      ready: !state.tableMissing,
      data: APP_SETTINGS.map((definition) => {
        const entry = state.entries[definition.key];
        return {
          key: definition.key,
          code: definition.code,
          group: definition.group,
          label: definition.label,
          help: definition.help,
          default: definition.defaultValue,
          value: entry.value,
          isDefault: entry.isDefault,
          needsAttention: entry.needsAttention,
          version: entry.version,
          updatedAt: entry.updatedAt,
          updatedByName: entry.updatedById ? nameById.get(entry.updatedById) ?? "Unknown user" : null,
          affectedRoles: definition.affectedRoles,
          warnOn: definition.warnOn,
          warnOff: definition.warnOff,
          unchanged: definition.unchanged,
          ...(definition.key === "stock.office_can_approve_own_usage"
            ? { approverCount: { office: activeOffice, managers: activeManagers } }
            : {})
        };
      })
    },
    { headers: NO_STORE }
  );
}

export const GET = withCompanyRequest(handleGET);
