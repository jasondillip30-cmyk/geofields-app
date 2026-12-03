import { NextResponse, type NextRequest } from "next/server";

import { requireActiveApiSession } from "@/lib/auth/api-guard";
import { canDecideStockUsage, canManageInventoryApprovalActions } from "@/lib/auth/approval-policy";
import { prisma } from "@/lib/prisma";

import { loadWorkflowSettingsForDecision } from "./read";

const MISSING_PERMISSION = "Forbidden: missing required permission 'inventory:approve'.";

function forbidden(message = MISSING_PERMISSION) {
  return { ok: false as const, response: NextResponse.json({ message }, { status: 403 }) };
}

/**
 * Entry guard for stock-use decisions (GF-6 S5 + Q3). Office (inventory:approve) passes as before.
 * A Manager passes only while S5 is OFF, and then only for requests an Office user created.
 * Everyone else gets the same 403 as before.
 */
export async function requireStockUsageDecider(request: NextRequest) {
  const auth = await requireActiveApiSession(request);
  if (!auth.ok) return auth;
  if (canManageInventoryApprovalActions(auth.session.role)) {
    return { ok: true as const, session: auth.session };
  }
  if (auth.session.role !== "MANAGER") return forbidden();
  const loaded = await loadWorkflowSettingsForDecision();
  if (!loaded.ok) return { ok: false as const, response: loaded.response };
  if (loaded.settings["stock.office_can_approve_own_usage"]) return forbidden();
  return { ok: true as const, session: auth.session };
}

/** Per-record check once the request or batch is loaded. */
export async function authorizeStockUsageDecision(input: {
  session: { userId: string; role: string };
  requestedById: string | null;
  action: "approve" | "issue" | "reject";
}) {
  const isApprover = canManageInventoryApprovalActions(input.session.role);
  const own = Boolean(input.requestedById) && input.requestedById === input.session.userId;
  if (isApprover && (!own || input.action === "reject")) {
    return { ok: true as const, selfApprovedRule: null };
  }
  const loaded = await loadWorkflowSettingsForDecision();
  if (!loaded.ok) return { ok: false as const, response: loaded.response };
  const requester = input.requestedById
    ? await prisma.user.findUnique({ where: { id: input.requestedById }, select: { role: true } })
    : null;
  const decision = canDecideStockUsage({
    role: input.session.role,
    actorId: input.session.userId,
    requestedById: input.requestedById,
    requesterRole: requester?.role ?? null,
    action: input.action,
    officeCanApproveOwn: loaded.settings["stock.office_can_approve_own_usage"]
  });
  if (!decision.ok) return forbidden(decision.message);
  return { ok: true as const, selfApprovedRule: decision.selfApprovedRule };
}
