// Membership approval (spec 3.3 item 3): PENDING -> ACTIVE by an Admin or Manager of the same company, final role
// within rule 2; deny, remove and leave (item 6, Sentinel B2-12) end a membership without deleting the row.
// Scoped client (company forced), actor and target row-locked like the employee routes.
import type { UserRole } from "@prisma/client";

import { recordAuditLog } from "@/lib/audit";
import { canGrantRole, parseMemberRole } from "@/lib/auth/member-rules";
import { sessionVersionBump } from "@/lib/auth/session-version";
import { requireCompanyId } from "@/lib/db/company-context";
import { verifyAccountOfApprovedMembership } from "@/lib/auth/accounts/approval-verification";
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
    // Bore (block 4): every role change has its own change_role row, also when it happens at approval.
    if (role !== target.role) {
      await recordAuditLog({
        db: tx, module: "employees", entityType: "employee", entityId: target.id, action: "change_role",
        description: `Changed ${target.fullName} from ${target.role.toLowerCase()} to ${role.toLowerCase()} at approval.`, before: { role: target.role }, after: { role },
        actor: { id: actor.id, name: actor.fullName, role: actor.role }
      });
    }
    // Wave 1 (plan 9, Resend deferred; Frankie's decision): an ADMIN's approval also marks the person's email verified, in this same
    // transaction, only through this company's membership row, and revokes any verification code still live. A Manager's approval
    // does not (an Admin vouches for the address). The audit row names the actor, the target account, the company and the action.
    if (actor.role === "ADMIN") {
      const verification = await verifyAccountOfApprovedMembership(tx, target.id);
      if (verification?.newlyVerified) {
        await recordAuditLog({
          db: tx, module: "employees", entityType: "employee", entityId: target.id, action: "email_verified_by_approval",
          description: `Email marked verified by ${actor.fullName} (Admin) when approving ${target.fullName}.`,
          after: { accountId: verification.accountId, companyId: requireCompanyId("approveMembership"), membershipId: target.id, revokedVerificationRows: verification.revokedVerificationRows },
          actor: { id: actor.id, name: actor.fullName, role: actor.role }
        });
      }
    }
    return updated;
  });
}

/**
 * Spec 3.3 item 6 (Sentinel B2-12): ending a membership keeps the row (business history points to it): status
 * REMOVED, inactive, removedAt, not a safety reviewer, membership sessionVersion bumped (the per-request check
 * refuses its sessions at once). The caller then revokes that membership's LoginSession rows.
 * The member's own open invites and join links are revoked in the same transaction (Sentinel B2-12 with B2-01): they
 * would fail the creator check at accept anyway, and this way the lists show them as revoked. The FKs from
 * UserInvite / JoinLink.createdById stay Restrict; nothing deletes the row, so they never fire (the old hard delete
 * answered 500 here).
 */
async function endMembership(tx: Parameters<Parameters<typeof prisma.$transaction>[0]>[0], actor: { id: string; fullName: string; role: UserRole }, membershipId: string, now: Date) {
  await tx.user.update({
    where: { id: membershipId },
    data: { status: "REMOVED", isActive: false, isSafetyReviewer: false, removedAt: now, ...sessionVersionBump({ activeChanged: true }) }
  });
  const invites = await tx.userInvite.updateMany({ where: { createdById: membershipId, acceptedAt: null, revokedAt: null }, data: { revokedAt: now } });
  const joinLinks = await tx.joinLink.updateMany({ where: { createdById: membershipId, revokedAt: null }, data: { revokedAt: now } });
  if (invites.count + joinLinks.count > 0) {
    await recordAuditLog({
      db: tx, module: "employees", entityType: "employee", entityId: membershipId, action: "creator_links_revoked",
      description: `Revoked ${invites.count} open invite(s) and ${joinLinks.count} join link(s) created by this member.`,
      after: { invites: invites.count, joinLinks: joinLinks.count },
      actor: { id: actor.id, name: actor.fullName, role: actor.role }
    });
  }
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
    await endMembership(tx, actor, target.id, now);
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
    await endMembership(tx, actor, target.id, now);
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
    await endMembership(tx, actor, actor.id, now);
    await auditMembershipChange(tx, actor, actor, "leave");
    await auditSafetyReviewerChange(tx, actor, actor.id, actor.isSafetyReviewer, false);
    return actor.id;
  });
  await revokeMembershipSessions(left);
  return { id: left, status: "REMOVED" as const };
}
