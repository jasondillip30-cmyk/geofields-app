// Membership approval (spec 3.3 item 3): PENDING -> ACTIVE by an Admin or Manager of the same company, final role
// within rule 2; deny, remove and leave (item 6, Sentinel B2-12) end a membership without deleting the row.
// Scoped client (company forced), actor and target row-locked like the employee routes.
import { recordAuditLog } from "@/lib/audit";
import { canGrantRole, parseMemberRole } from "@/lib/auth/member-rules";
import { sessionVersionBump } from "@/lib/auth/session-version";
import { requireCompanyId } from "@/lib/db/company-context";
import { revokeMembershipSessions } from "@/lib/auth/accounts/login-sessions";
import { assertEmployeeChangeAllowed, assertLastAdminKept, auditMembershipChange, auditSafetyReviewerChange, EmployeeAccessError, lockEmployeeAccess } from "@/lib/employee-reviewer-access";
import { prisma } from "@/lib/prisma";

export async function approveMembership(actorId: string, membershipId: string, requestedRole: unknown) {
  return prisma.$transaction(async (tx) => {
    const { actor, target } = await lockEmployeeAccess(tx, actorId, membershipId);
    if (!target || target.id === actor.id) throw new EmployeeAccessError("Member not found.", 404);
    const row = await tx.user.findFirst({ where: { id: target.id }, select: { status: true } });
    if (row?.status !== "PENDING") throw new EmployeeAccessError("This person is not waiting for approval.", 409);
    const role = requestedRole === undefined || requestedRole === null ? target.role : parseMemberRole(requestedRole);
    if (!role) throw new EmployeeAccessError("Choose a role.", 400);
    if (!canGrantRole(actor.role, role, requireCompanyId("approveMembership"))) throw new EmployeeAccessError("You cannot approve someone with this role.", 403);
    const roleRef = await tx.role.findUnique({ where: { name: role }, select: { id: true } });
    const updated = await tx.user.update({
      where: { id: target.id },
      // Sentinel B2-02: PENDING members are created inactive; approval activates them.
      data: { status: "ACTIVE", isActive: true, role, roleId: roleRef?.id ?? null, ...sessionVersionBump({ roleChanged: role !== target.role, activeChanged: true }) },
      select: { id: true, fullName: true, role: true, status: true }
    });
    await recordAuditLog({
      db: tx, module: "employees", entityType: "employee", entityId: target.id, action: "membership_approved",
      description: `Approved as ${role.toLowerCase()}.`, before: { status: "PENDING", role: target.role }, after: { status: "ACTIVE", role },
      actor: { id: actor.id, name: actor.fullName, role: actor.role }
    });
    return updated;
  });
}

/**
 * Spec 3.3 item 6 (Sentinel B2-12): ending a membership keeps the row (business history points to it): status
 * REMOVED, inactive, removedAt, not a safety reviewer, membership sessionVersion bumped (the per-request check
 * refuses its sessions at once). The caller then revokes that membership's LoginSession rows.
 */
async function endMembership(tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], membershipId: string, now: Date) {
  await tx.user.update({
    where: { id: membershipId },
    data: { status: "REMOVED", isActive: false, isSafetyReviewer: false, removedAt: now, ...sessionVersionBump({ activeChanged: true }) }
  });
}

/**
 * An Admin or Manager removes an ACTIVE member (spec 3.3 item 6). Rule 2 (only an Admin removes an Admin or a
 * Manager), rule 3 (not yourself: use leave), rule 4 (last ACTIVE Admin stays), safety reviewer access must be
 * taken away first (as before). Audited as remove_member.
 */
export async function removeMembership(actorId: string, membershipId: string, now = new Date()) {
  const removed = await prisma.$transaction(async (tx) => {
    const { actor, target, activeAdminIds } = await lockEmployeeAccess(tx, actorId, membershipId);
    if (!target || target.status === "REMOVED") throw new EmployeeAccessError("Employee not found.", 404);
    if (target.status === "PENDING") throw new EmployeeAccessError("This person is waiting for approval. Deny the request instead.", 409);
    assertEmployeeChangeAllowed(actor, target, "delete");
    assertLastAdminKept(activeAdminIds, target, "delete");
    if (target.isSafetyReviewer) throw new EmployeeAccessError("Remove safety reviewer access before deleting this employee.", 409);
    await endMembership(tx, target.id, now);
    await auditMembershipChange(tx, actor, target, "delete");
    return target.id;
  });
  await revokeMembershipSessions(removed);
  return { id: removed, status: "REMOVED" as const };
}

/** An Admin or Manager turns down a PENDING member (spec 3.3 item 3); same rules as removal. Audited. */
export async function denyMembership(actorId: string, membershipId: string, now = new Date()) {
  const denied = await prisma.$transaction(async (tx) => {
    const { actor, target } = await lockEmployeeAccess(tx, actorId, membershipId);
    if (!target || target.id === actor.id) throw new EmployeeAccessError("Member not found.", 404);
    if (target.status !== "PENDING") throw new EmployeeAccessError("This person is not waiting for approval.", 409);
    assertEmployeeChangeAllowed(actor, target, "delete");
    await endMembership(tx, target.id, now);
    await auditMembershipChange(tx, actor, target, "deny");
    return target.id;
  });
  await revokeMembershipSessions(denied);
  return { id: denied, status: "REMOVED" as const };
}

/**
 * A member leaves the company of their current session (spec 3.3 item 6). Refused for the last ACTIVE Admin (rule
 * 4). A safety reviewer's access ends with the membership (audited). Their other companies are untouched.
 */
export async function leaveCompany(membershipId: string, now = new Date()) {
  const left = await prisma.$transaction(async (tx) => {
    const { actor, activeAdminIds } = await lockEmployeeAccess(tx, membershipId, membershipId, { requireManager: false });
    assertLastAdminKept(activeAdminIds, actor, "delete");
    await endMembership(tx, actor.id, now);
    await auditMembershipChange(tx, actor, actor, "leave");
    await auditSafetyReviewerChange(tx, actor, actor.id, actor.isSafetyReviewer, false);
    return actor.id;
  });
  await revokeMembershipSessions(left);
  return { id: left, status: "REMOVED" as const };
}
