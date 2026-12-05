// Membership approval (spec 3.3 item 3): PENDING -> ACTIVE by an Admin or Manager of the same company, final role
// within rule 2; deny, remove and leave (item 6, Sentinel B2-12) end a membership without deleting the row.
// Scoped client (company forced), actor and target row-locked like the employee routes.
import type { UserRole } from "@prisma/client";

import { recordAuditLog } from "@/lib/audit";
import { ACTIVE_MEMBER_WHERE, canGrantRole, parseMemberRole, roleOfferedInCompany } from "@/lib/auth/member-rules";
import { isSafetyReviewerEligible } from "@/lib/safety-incident-policy";
import { sessionVersionBump } from "@/lib/auth/session-version";
import { requireCompanyId } from "@/lib/db/company-context";
import { accountBelongsElsewhere } from "@/lib/auth/accounts/memberships";
import { issueAdminResetLink } from "@/lib/auth/accounts/admin-reset";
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

/**
 * Wave 1 (plan 9, Resend deferred): an ADMIN makes a password reset link for an ACTIVE member of THEIR company, to copy to the person.
 * The member is found through this company's membership rows only (another company's id is a 404), the account must not also belong to
 * another company (409: the link would open that company too), the link lasts 24 hours, is single use and replaces any other live reset
 * link of the account. Audited (actor, target membership and account, company, expiry), never the link. Nothing is mailed.
 */
export async function issueMemberResetLink(actorId: string, membershipId: string) {
  return prisma.$transaction(async (tx) => {
    const { actor, target } = await lockEmployeeAccess(tx, actorId, membershipId);
    if (actor.role !== "ADMIN") throw new EmployeeAccessError("Only an Admin can make a password reset link.", 403);
    if (!target) throw new EmployeeAccessError("Member not found.", 404);
    // Sentinel S3: an Admin cannot make a reset link for ANOTHER Admin (that would let one Admin take over a peer's account; the
    // second factor is not cleared, but the password is). An Admin may still make one for themselves.
    if (target.role === "ADMIN" && target.id !== actor.id) throw new EmployeeAccessError("A reset link cannot be made for another Admin.", 403);
    // Scout F1: a deactivated member (isActive false) can still carry status ACTIVE: no link for them either.
    const row = await tx.user.findFirst({ where: { id: target.id }, select: { accountId: true, status: true, isActive: true } });
    if (!row?.accountId || row.status !== "ACTIVE" || !row.isActive) throw new EmployeeAccessError("A reset link can only be made for an active member.", 409);
    const companyId = requireCompanyId("issueMemberResetLink");
    // Sentinel S3: the token is written in THIS transaction (scoped raw SQL), next to the audit row below: both or neither.
    const issued = await issueAdminResetLink(tx, target.id);
    if (!issued.ok) {
      throw new EmployeeAccessError(
        issued.reason === "shared_account"
          ? "This person also belongs to another company, so a link from here would give access to that company too. They need to reset their own password."
          : "This person cannot sign in.",
        409
      );
    }
    await recordAuditLog({
      db: tx, module: "employees", entityType: "employee", entityId: target.id, action: "password_reset_link_issued",
      description: `Made a password reset link for ${target.fullName} (valid 24 hours, single use).`,
      after: { accountId: row.accountId, companyId, membershipId: target.id, expiresAt: issued.expiresAt.toISOString(), revokedOtherLinks: issued.revokedOtherLinks },
      actor: { id: actor.id, name: actor.fullName, role: actor.role }
    });
    return { path: issued.linkPath, expiresAt: issued.expiresAt.toISOString() };
  });
}

/**
 * Sentinel S5: a Manager's approval does not verify an email, so an ACTIVE member approved by a Manager stays unverified (and, if a
 * Manager or Admin, cannot enrol in 2FA). This is the Admin's separate action for that: an ADMIN marks the email of an ACTIVE member
 * of THEIR company verified, in one scoped transaction with its audit row (`email_verified_by_admin`: actor, account, company,
 * membership). Not for yourself (an Admin cannot vouch for their own address), not for PENDING members (approval does that), and
 * refused for an account that also belongs to another company (the verification is global to the account).
 */
export async function verifyMemberEmail(actorId: string, membershipId: string, now = new Date()) {
  return prisma.$transaction(async (tx) => {
    const { actor, target } = await lockEmployeeAccess(tx, actorId, membershipId);
    if (actor.role !== "ADMIN") throw new EmployeeAccessError("Only an Admin can verify an email address.", 403);
    if (!target || target.id === actor.id) throw new EmployeeAccessError("Member not found.", 404);
    const row = await tx.user.findFirst({ where: { id: target.id }, select: { accountId: true, status: true, isActive: true } });
    if (!row?.accountId || row.status !== "ACTIVE" || !row.isActive) throw new EmployeeAccessError("Only an active member's email can be verified here.", 409);
    const companyId = requireCompanyId("verifyMemberEmail");
    if (await accountBelongsElsewhere(row.accountId, companyId)) throw new EmployeeAccessError("This person also belongs to another company, so their email cannot be verified from here.", 409);
    const verification = await verifyAccountOfApprovedMembership(tx, target.id, now);
    if (!verification) throw new EmployeeAccessError("Member not found.", 404);
    if (!verification.newlyVerified) throw new EmployeeAccessError("This email is already verified (or the account is disabled).", 409);
    await recordAuditLog({
      db: tx, module: "employees", entityType: "employee", entityId: target.id, action: "email_verified_by_admin",
      description: `Email marked verified by ${actor.fullName} (Admin) for ${target.fullName}.`,
      after: { accountId: verification.accountId, companyId, membershipId: target.id, revokedVerificationRows: verification.revokedVerificationRows },
      actor: { id: actor.id, name: actor.fullName, role: actor.role }
    });
    return { id: target.id, emailVerified: true as const };
  });
}

/**
 * Give up admin (Jason, Dec 5): an ACTIVE Admin steps down to another role of this company, only while at least one
 * OTHER active Admin stays (spec 3.3 rule 4). This is the one self role change rule 3 allows, and only downwards
 * from Admin. Race-safe: lockEmployeeAccess locks the caller and every ACTIVE Admin membership of the company
 * FOR UPDATE in this transaction, so two Admins stepping down at once cannot leave zero (the second sees one Admin
 * and is refused). Bumps the membership sessionVersion (role change), takes away safety reviewer access the new role
 * cannot hold, and writes AuditLog (admin_step_down plus change_role).
 */
export async function stepDownAdmin(membershipId: string, requestedRole: unknown) {
  return prisma.$transaction(async (tx) => {
    const { actor, activeAdminIds } = await lockEmployeeAccess(tx, membershipId, membershipId, { requireManager: false });
    if (actor.role !== "ADMIN") throw new EmployeeAccessError("Only an Admin can step down from Admin.", 403);
    const role = parseMemberRole(requestedRole);
    if (!role || role === "ADMIN" || !roleOfferedInCompany(role, requireCompanyId("stepDownAdmin"))) throw new EmployeeAccessError("Choose the role you want instead of Admin.", 400);
    assertLastAdminKept(activeAdminIds, actor, { role, isActive: true });
    const isSafetyReviewer = actor.isSafetyReviewer && isSafetyReviewerEligible(role, true);
    const roleRef = await tx.role.findUnique({ where: { name: role }, select: { id: true } });
    const updated = await tx.user.update({
      where: { id: actor.id },
      data: { role, roleId: roleRef?.id ?? null, isSafetyReviewer, ...sessionVersionBump({ roleChanged: true }) },
      select: { id: true, role: true, isSafetyReviewer: true }
    });
    await recordAuditLog({
      db: tx, module: "employees", entityType: "employee", entityId: actor.id, action: "admin_step_down",
      description: `${actor.fullName} stepped down from Admin to ${role.toLowerCase()}.`,
      before: { role: "ADMIN", activeAdmins: activeAdminIds.length }, after: { role, activeAdmins: activeAdminIds.length - 1 },
      actor: { id: actor.id, name: actor.fullName, role: actor.role }
    });
    await auditMembershipChange(tx, actor, actor, { role, isActive: true });
    await auditSafetyReviewerChange(tx, actor, actor.id, actor.isSafetyReviewer, isSafetyReviewer);
    return updated;
  });
}

/** For the step-down panel: is the caller an Admin, and how many OTHER active Admins does the company have. */
export async function adminStepDownState(membershipId: string) {
  const [me, admins] = await Promise.all([
    prisma.user.findFirst({ where: { id: membershipId }, select: { role: true } }),
    prisma.user.count({ where: { role: "ADMIN", ...ACTIVE_MEMBER_WHERE, id: { not: membershipId } } })
  ]);
  return { isAdmin: me?.role === "ADMIN", otherActiveAdmins: admins, canStepDown: me?.role === "ADMIN" && admins > 0 };
}
