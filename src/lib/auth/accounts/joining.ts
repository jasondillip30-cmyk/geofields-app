// Joining a company (spec 3.3 items 2 and 3, section 10 item 6): the accept side of email invites and join links,
// run by the joining person's account before it has a session in that company. The token is looked up globally
// (it is the only thing the person has). Linking a membership or invite to an account is account work, which the
// scoped client refuses by design (scoped-prisma checkCompanyValue), so the claim, the membership and the audit row
// are written here with the unscoped client in one transaction, every row naming the token's company explicitly;
// the join-link row lock runs through rawScoped inside runAsCompany(that company).
// - Invite: single use (atomic claim: not accepted, not revoked, not expired), bound to the invited email (the
//   account's email must equal it); counts as email verification for that address only; ACTIVE membership with the
//   invite's role (or reactivates a REMOVED one). Needs a usable company.
// - Join link: not revoked, not expired, under maxUses (row lock, so 20 parallel uses cannot pass the cap); PENDING when
//   the link requires approval, the person was REMOVED (B2-11) or (Wave 1, plan 9) the account's email is NOT verified, else
//   ACTIVE; the same account using it again is a no-op that does not count a use. A join link never verifies an email; the
//   approving Admin does (memberships.ts approveMembership, same transaction as the approval).
// - Both (Sentinel B2-01): the creator's authority is re-checked at accept time, under a row lock: an invite needs
//   its creator to be an ACTIVE, active member who may still grant the invite's role (rule 2); a join link needs
//   its creator to still be an ACTIVE, active Admin. A revoked, demoted, deactivated or removed creator's open
//   invites and links stop working.
// Every failure is one message per kind; nothing says whether the person is already a member elsewhere.
import { Prisma, type UserRole } from "@prisma/client";

import { recordAccountEvent } from "@/lib/auth/accounts/events";
import { sha256Hex } from "@/lib/auth/accounts/crypto-util";
import { canGrantRole } from "@/lib/auth/member-rules";
import { sessionVersionBump } from "@/lib/auth/session-version";
import { runAsJoiningCompany } from "@/lib/db/company-context";
import { rawScoped } from "@/lib/db/raw-scoped";
import type { ScopedDb } from "@/lib/db/scoped-types";
import { unscopedPrisma } from "@/lib/db/unscoped";

type Tx = Prisma.TransactionClient;

/** AuditLog row in `companyId` (same shape as recordAuditLog; this client does not stamp the company). */
async function audit(tx: Tx, companyId: string, row: { entityType: string; entityId: string; action: string; description: string; before?: unknown; after: unknown; actor: { id: string; name: string; role: UserRole } }) {
  await tx.auditLog.create({
    data: {
      companyId, module: "employees", entityType: row.entityType, entityId: row.entityId, action: row.action, description: row.description,
      ...(row.before === undefined ? {} : { beforeValueJson: JSON.stringify(row.before) }),
      afterValueJson: JSON.stringify(row.after), actorId: row.actor.id, actorName: row.actor.name, actorRole: row.actor.role
    }
  });
}

export const INVITE_FAILURE_MESSAGE = "This invite is not valid.";
export const JOIN_FAILURE_MESSAGE = "This join link is not valid.";
/** User.passwordHash is NOT NULL from before accounts; sign-in reads Account only, so new memberships hold this. */
export const MEMBERSHIP_NO_PASSWORD = "account-login-only";

/**
 * Sentinel B2-01: does the invite / link creator still hold the authority it had? Locks the creator's membership row
 * FOR SHARE, so a concurrent demotion (lockEmployeeAccess takes FOR UPDATE) waits for this accept or runs first.
 * Must run inside runAsCompany(companyId).
 */
async function creatorStillAllowed(tx: Tx, creatorId: string, allowed: (role: UserRole) => boolean, options: { lock?: boolean } = {}) {
  const [creator] = await rawScoped<Array<{ role: UserRole; isActive: boolean; status: string }>>(tx as unknown as ScopedDb, "invite creator authority", (company) => Prisma.sql`
    SELECT "role", "isActive", "status"::text AS "status" FROM "User" WHERE "id" = ${creatorId} AND ${company()} ${options.lock === false ? Prisma.empty : Prisma.sql`FOR SHARE`}`);
  return Boolean(creator && creator.isActive && creator.status === "ACTIVE" && allowed(creator.role));
}

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** `alreadyMember`: Bore (block 4) - an ACTIVE member accepted an invite; the invite is used, their role is kept.
 *  Scout F8: also for a join link used by an ACTIVE member (nothing changes, no use counted). */
export type JoinResult = { ok: true; membershipId: string; companyId: string; state: "active" | "pending"; alreadyMember?: { role: UserRole } } | { ok: false };

type JoiningAccount = { id: string; email: string; firstName: string; surname: string; emailVerifiedAt: Date | null; disabledAt: Date | null };

async function loadAccount(accountId: string): Promise<JoiningAccount | null> {
  return unscopedPrisma.account.findUnique({ where: { id: accountId }, select: { id: true, email: true, firstName: true, surname: true, emailVerifiedAt: true, disabledAt: true } });
}

type Membership = { id: string; status: "ACTIVE" | "PENDING"; role: UserRole; created: boolean };

/**
 * Creates the membership, or brings back a REMOVED one; an existing PENDING/ACTIVE one is returned unchanged.
 * Bore (block 4): bringing back a row with a different role writes a change_role AuditLog row (before/after).
 */
async function upsertMembership(
  tx: Tx,
  companyId: string,
  account: JoiningAccount,
  role: UserRole,
  status: "ACTIVE" | "PENDING",
  source: { inviteId?: string; joinLinkId?: string }
): Promise<Membership> {
  const existing = await tx.user.findFirst({ where: { companyId, accountId: account.id }, select: { id: true, status: true, role: true } });
  const roleRef = await tx.role.findUnique({ where: { name: role }, select: { id: true } });
  // An invite (status ACTIVE) also admits someone still waiting on a join-link approval.
  const promote = existing?.status === "PENDING" && status === "ACTIVE";
  if (existing && existing.status !== "REMOVED" && !promote) return { id: existing.id, status: existing.status, role: existing.role, created: false };
  if (existing) {
    await tx.user.update({
      where: { id: existing.id, companyId },
      data: { role, roleId: roleRef?.id ?? null, status, isActive: status === "ACTIVE", removedAt: null, ...source, ...sessionVersionBump({ roleChanged: true, activeChanged: true }) }
    });
    if (existing.role !== role) {
      const name = `${account.firstName} ${account.surname}`.trim();
      await audit(tx, companyId, {
        entityType: "employee", entityId: existing.id, action: "change_role",
        description: `${name}'s role changed from ${existing.role.toLowerCase()} to ${role.toLowerCase()} by ${source.inviteId ? "an invite" : "a join link"}.`,
        before: { role: existing.role, status: existing.status }, after: { role, status, ...source }, actor: { id: existing.id, name, role }
      });
    }
    return { id: existing.id, status, role, created: true };
  }
  const created = await tx.user.create({
    data: {
      companyId, accountId: account.id, email: account.email, fullName: `${account.firstName} ${account.surname}`.trim(), passwordHash: MEMBERSHIP_NO_PASSWORD,
      // Sentinel B2-02: a PENDING member is inactive until approved, so it stays out of pickers and lists.
      role, roleId: roleRef?.id ?? null, status, isActive: status === "ACTIVE", ...source
    },
    select: { id: true }
  });
  return { id: created.id, status, role, created: true };
}

export async function acceptInvite(accountId: string, token: unknown, options: { ip?: string | null; now?: Date } = {}): Promise<JoinResult> {
  const now = options.now ?? new Date();
  if (typeof token !== "string" || !TOKEN_SHAPE.test(token)) return { ok: false };
  const invite = await unscopedPrisma.userInvite.findUnique({
    where: { tokenHash: sha256Hex(token) },
    select: { id: true, companyId: true, email: true, role: true, createdById: true, acceptedAt: true, revokedAt: true, expiresAt: true, company: { select: { status: true } } }
  });
  const account = await loadAccount(accountId);
  if (!invite || !account || account.disabledAt) return { ok: false };
  if (invite.acceptedAt || invite.revokedAt || invite.expiresAt <= now || invite.company.status !== "ACTIVE") return { ok: false };
  if (account.email !== invite.email) return { ok: false };

  let result: Membership;
  try {
    const claimed = await runAsJoiningCompany(invite.companyId, () => unscopedPrisma.$transaction(async (tx) => {
      if (!(await creatorStillAllowed(tx, invite.createdById, (role) => canGrantRole(role, invite.role, invite.companyId)))) return null;
      const claim = await tx.userInvite.updateMany({
        where: { id: invite.id, companyId: invite.companyId, acceptedAt: null, revokedAt: null, expiresAt: { gt: now } },
        data: { acceptedAt: now, acceptedAccountId: account.id }
      });
      if (claim.count !== 1) return null;
      const membership = await upsertMembership(tx, invite.companyId, account, invite.role, "ACTIVE", { inviteId: invite.id });
      // Bore (block 4): an ACTIVE member keeps their role; the invite is still used up (claimed above).
      const already = !membership.created && membership.status === "ACTIVE";
      await audit(tx, invite.companyId, {
        entityType: "invite", entityId: invite.id, action: "invite_accepted",
        description: already
          ? `Invite used by someone already a member; their role stays ${membership.role.toLowerCase()} (the invite said ${invite.role.toLowerCase()}).`
          : `Invite accepted as ${invite.role.toLowerCase()}.`,
        after: { membershipId: membership.id, role: membership.role, ...(already ? { alreadyMember: true, invitedRole: invite.role } : {}) },
        actor: { id: membership.id, name: `${account.firstName} ${account.surname}`.trim(), role: membership.role }
      });
      return membership;
    }));
    if (!claimed) return { ok: false };
    result = claimed;
  } catch (error) {
    // A legacy membership row with this email but no account (company-scoped email unique): not joinable here.
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { ok: false };
    throw error;
  }
  // The invite link counts as email verification for the invited address only (spec 3.1).
  // Wave 1 (Sentinel block 8 should-fix, as 07d1670): in one transaction the address is verified AND any code or link still
  // live from before is revoked, so an old code used from another browser cannot reach finish() and clear the password.
  if (!account.emailVerifiedAt) {
    await unscopedPrisma.$transaction(async (tx) => {
      await tx.account.updateMany({ where: { id: account.id, emailVerifiedAt: null }, data: { emailVerifiedAt: now } });
      await tx.accountToken.updateMany({ where: { accountId: account.id, kind: "VERIFY_EMAIL", usedAt: null, revokedAt: null }, data: { revokedAt: now } });
    });
  }
  if (result.created) await recordAccountEvent(account.id, "membership_joined", { ip: options.ip, details: { via: "invite", companyId: invite.companyId } });
  const alreadyMember = !result.created && result.status === "ACTIVE" ? { role: result.role } : undefined;
  return { ok: true, membershipId: result.id, companyId: invite.companyId, state: result.status === "ACTIVE" ? "active" : "pending", ...(alreadyMember ? { alreadyMember } : {}) };
}

type LockedLink = { id: string; createdById: string; role: UserRole; requiresApproval: boolean; expiresAt: Date; maxUses: number | null; useCount: number; revokedAt: Date | null };

/**
 * Wave 1 (staff-batch-plan section 9; Resend is deferred, so there is no verification mail): an UNVERIFIED account may use a
 * join link, but only ever lands PENDING, whatever the link says. Nothing is verified here. The Admin who approves the
 * membership (company-scoped) is what verifies the address. (Spec 3.1 used to refuse unverified accounts here.)
 */
export async function acceptJoinLink(accountId: string, token: unknown, options: { ip?: string | null; now?: Date } = {}): Promise<JoinResult> {
  const now = options.now ?? new Date();
  if (typeof token !== "string" || !TOKEN_SHAPE.test(token)) return { ok: false };
  const found = await unscopedPrisma.joinLink.findUnique({ where: { tokenHash: sha256Hex(token) }, select: { id: true, companyId: true, company: { select: { status: true } } } });
  const account = await loadAccount(accountId);
  if (!found || !account || account.disabledAt || found.company.status !== "ACTIVE") return { ok: false };

  let result: Membership | null;
  try {
    result = await runAsJoiningCompany(found.companyId, () => unscopedPrisma.$transaction(async (tx) => {
      // Row lock: parallel uses queue here, so useCount never passes maxUses.
      const [link] = await rawScoped<LockedLink[]>(tx as unknown as ScopedDb, "join link use", (company) => Prisma.sql`
        SELECT "id", "createdById", "role", "requiresApproval", "expiresAt", "maxUses", "useCount", "revokedAt"
        FROM "JoinLink" WHERE "id" = ${found.id} AND ${company()} FOR UPDATE`);
      if (!link || link.revokedAt || link.expiresAt <= now) return null;
      if (!(await creatorStillAllowed(tx, link.createdById, (role) => role === "ADMIN"))) return null;
      const existing = await tx.user.findFirst({ where: { companyId: found.companyId, accountId: account.id }, select: { id: true, status: true, role: true } });
      if (existing && existing.status !== "REMOVED") return { id: existing.id, status: existing.status as "ACTIVE" | "PENDING", role: existing.role, created: false }; // no-op, no use counted
      if (link.maxUses !== null && link.useCount >= link.maxUses) return null;
      await tx.joinLink.update({ where: { id: link.id, companyId: found.companyId }, data: { useCount: { increment: 1 } } });
      // Sentinel B2-11: someone who was removed (or left) comes back by a join link only as PENDING, whatever the
      // link says; an Admin approves them again. An invite (an Admin's or a Manager's own decision) may reactivate.
      // Wave 1 (plan 9): an unverified email is also always PENDING (the approving Admin verifies it).
      // Wave 1 (Bore): EVERY join-link signup is PENDING, whatever the link's requiresApproval says (links made before this rule, or
      // rows written some other way, may still carry false): an Admin approves every person. Enforced here, on the server, at use time.
      const needsApproval = true;
      const membership = await upsertMembership(tx, found.companyId, account, link.role, needsApproval ? "PENDING" : "ACTIVE", { joinLinkId: link.id });
      await audit(tx, found.companyId, {
        entityType: "join_link", entityId: link.id, action: "join_link_used",
        description: needsApproval ? `Asked to join with a join link (waiting for approval${account.emailVerifiedAt ? "" : "; email not verified yet"}).` : "Joined with a join link.",
        after: { membershipId: membership.id, role: link.role, status: membership.status, ...(account.emailVerifiedAt ? {} : { emailVerified: false }) },
        actor: { id: membership.id, name: `${account.firstName} ${account.surname}`.trim(), role: link.role }
      });
      return membership;
    }));
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") return { ok: false };
    throw error;
  }
  if (!result) return { ok: false };
  if (result.created) await recordAccountEvent(account.id, "membership_joined", { ip: options.ip, details: { via: "join_link", companyId: found.companyId } });
  // Scout block-4 F8: an ACTIVE member who opens a join link gets "already a member as <role>" (no use counted).
  const alreadyMember = !result.created && result.status === "ACTIVE" ? { role: result.role } : undefined;
  return { ok: true, membershipId: result.id, companyId: found.companyId, state: result.status === "ACTIVE" ? "active" : "pending", ...(alreadyMember ? { alreadyMember } : {}) };
}

export { SIGNUP_TOKEN_EMAIL_MESSAGE, SIGNUP_TOKEN_INVALID_MESSAGE, SIGNUP_TOKEN_REQUIRED_MESSAGE } from "@/lib/auth/signup-messages";

export type SignupTokenCheck = { ok: true } | { ok: false; reason: "missing" | "invalid" | "email" };

/**
 * Wave 1 (R2): /signup needs a live invite or join token. This only LOOKS: nothing is claimed, counted or changed, so the link
 * still works for the accept step afterwards. Live = found, not revoked, not expired, company ACTIVE, and (invite) not yet
 * accepted, (join link) under its maxUses. An invite is bound to its email: the signup address must be the invited one (it
 * could never accept it otherwise). For an invite the creator's authority is also checked here (Sentinel S1, read-only) and again at accept time. The token is never logged or put in a URL.
 */
export async function checkSignupToken(input: { kind: unknown; token: unknown }, email: string | null, now = new Date()): Promise<SignupTokenCheck> {
  const { kind, token } = input;
  if (token === undefined || token === null || token === "") return { ok: false, reason: "missing" };
  if ((kind !== "invite" && kind !== "join") || typeof token !== "string" || !TOKEN_SHAPE.test(token)) return { ok: false, reason: "invalid" };
  if (kind === "invite") {
    const invite = await unscopedPrisma.userInvite.findUnique({
      where: { tokenHash: sha256Hex(token) },
      select: { email: true, companyId: true, role: true, createdById: true, acceptedAt: true, revokedAt: true, expiresAt: true, company: { select: { status: true } } }
    });
    if (!invite || invite.acceptedAt || invite.revokedAt || invite.expiresAt <= now || invite.company.status !== "ACTIVE") return { ok: false, reason: "invalid" };
    if (email !== invite.email) return { ok: false, reason: "email" };
    // Sentinel S1: the same authority test as accept time, read-only (no lock, nothing changed): the creator must still be an ACTIVE
    // member allowed to grant this role (a demoted, removed or deactivated creator's stale invite no longer gets an account made).
    const creatorAllowed = await runAsJoiningCompany(invite.companyId, () => unscopedPrisma.$transaction((tx) =>
      creatorStillAllowed(tx, invite.createdById, (role) => canGrantRole(role, invite.role, invite.companyId), { lock: false })));
    if (!creatorAllowed) return { ok: false, reason: "invalid" };
    return { ok: true };
  }
  const link = await unscopedPrisma.joinLink.findUnique({
    where: { tokenHash: sha256Hex(token) },
    select: { revokedAt: true, expiresAt: true, maxUses: true, useCount: true, company: { select: { status: true } } }
  });
  if (!link || link.revokedAt || link.expiresAt <= now || link.company.status !== "ACTIVE") return { ok: false, reason: "invalid" };
  if (link.maxUses !== null && link.useCount >= link.maxUses) return { ok: false, reason: "invalid" };
  return { ok: true };
}
