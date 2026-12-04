// Server side of the cost toggle (dec4 spec §1): read the per-company, per-role setting and change it with an audit entry in the same
// transaction. Uses the company-scoped client, so it must run inside the request's company context.
import { Prisma, type UserRole } from "@prisma/client";

import { ADMIN_SETTINGS_AUDIT_MODULE } from "@/lib/app-settings/write";
import { auditActorFromSession, recordAuditLog } from "@/lib/audit";
import type { AuthSession } from "@/lib/auth/session-types";
import { prisma } from "@/lib/prisma";
import { COST_ROLES, DEFAULT_COST_VISIBILITY } from "@/lib/cost-visibility";

export type CostVisibilityEntry = { role: UserRole; visible: boolean; isDefault: boolean; version: number | null; updatedAt: Date | null; updatedById: string | null };
export const COST_VISIBILITY_ENTITY = "cost_visibility";

const tableMissing = (error: unknown) => error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2021";

/** Every role's effective value for the current company. Table not created yet = defaults. */
export async function readCostVisibility(): Promise<CostVisibilityEntry[]> {
  let rows: Array<{ role: UserRole; visible: boolean; version: number; updatedAt: Date; updatedById: string | null }> = [];
  try {
    rows = await prisma.costVisibilitySetting.findMany({ select: { role: true, visible: true, version: true, updatedAt: true, updatedById: true } });
  } catch (error) {
    if (!tableMissing(error)) throw error;
  }
  const byRole = new Map(rows.map((r) => [r.role, r]));
  return COST_ROLES.map((role) => {
    const r = byRole.get(role);
    return r
      ? { role, visible: r.visible, isDefault: false, version: r.version, updatedAt: r.updatedAt, updatedById: r.updatedById }
      : { role, visible: DEFAULT_COST_VISIBILITY[role], isDefault: true, version: null, updatedAt: null, updatedById: null };
  });
}

/**
 * May this role see costs in the current company? Read fresh on every call (no cache, like the workflow switches). Fails CLOSED: if the
 * setting cannot be read, costs are hidden (the settings screen itself never depends on this, so an Admin can always fix it).
 */
export async function canSeeCosts(role: UserRole | string | null | undefined): Promise<boolean> {
  if (!role || !(role in DEFAULT_COST_VISIBILITY)) return false;
  try {
    const row = await prisma.costVisibilitySetting.findUnique({ where: { role: role as UserRole } as never, select: { visible: true } });
    return row ? row.visible : DEFAULT_COST_VISIBILITY[role as UserRole];
  } catch (error) {
    if (tableMissing(error)) return DEFAULT_COST_VISIBILITY[role as UserRole];
    console.error("[cost-visibility] read failed; costs hidden", { errorName: error instanceof Error ? error.name : "UnknownError" });
    return false;
  }
}

export const isCostRole = (value: unknown): value is UserRole => typeof value === "string" && (COST_ROLES as readonly string[]).includes(value);

export type ChangeCostVisibilityResult =
  | { status: 200; changed: boolean; visible: boolean; version: number | null }
  | { status: 409 | 500 | 503; message: string };

class CostVisibilityConflict extends Error {}

/** One role's switch: optimistic version check (two Admins: one wins, one 409), audit entry (who, old -> new, reason) in the same transaction. */
export async function changeCostVisibility(input: { role: UserRole; value: boolean; expectedValue: boolean; reason: string; session: AuthSession }): Promise<ChangeCostVisibilityResult> {
  try {
    return await prisma.$transaction(async (tx) => {
      const row = await tx.costVisibilitySetting.findUnique({ where: { role: input.role } as never });
      const current = row ? row.visible : DEFAULT_COST_VISIBILITY[input.role];
      if (input.expectedValue !== current) return { status: 409 as const, message: "Someone changed this just now. Refresh." };
      if (input.value === current) return { status: 200 as const, changed: false, visible: current, version: row?.version ?? null };
      let version = 1;
      if (!row) {
        await tx.costVisibilitySetting.create({ data: { role: input.role, visible: input.value, version, updatedById: input.session.userId } as never });
      } else {
        version = row.version + 1;
        const updated = await tx.costVisibilitySetting.updateMany({ where: { role: input.role, version: row.version }, data: { visible: input.value, version, updatedById: input.session.userId } });
        if (updated.count !== 1) throw new CostVisibilityConflict();
      }
      await recordAuditLog({
        db: tx,
        module: ADMIN_SETTINGS_AUDIT_MODULE,
        entityType: COST_VISIBILITY_ENTITY,
        entityId: input.role,
        action: "cost_visibility_changed",
        description: `${input.session.name} turned cost visibility ${input.value ? "ON" : "OFF"} for the ${input.role.charAt(0) + input.role.slice(1).toLowerCase()} role. Reason: ${input.reason}`,
        before: { role: input.role, visible: current },
        after: { role: input.role, visible: input.value, reason: input.reason, version },
        actor: auditActorFromSession(input.session)
      });
      return { status: 200 as const, changed: true, visible: input.value, version };
    });
  } catch (error) {
    if (error instanceof CostVisibilityConflict || (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2002" || error.code === "P2034"))) {
      return { status: 409, message: "Someone changed this just now. Refresh." };
    }
    if (tableMissing(error)) return { status: 503, message: "Settings are not ready yet." };
    console.error("[cost-visibility] change failed; nothing was saved", { role: input.role, errorName: error instanceof Error ? error.name : "UnknownError" });
    return { status: 500, message: "Setting not saved. Try again." };
  }
}
