// Invites and join links, admin side (spec 3.3, section 10 item 6). Runs in the actor's company: the scoped client
// forces companyId on every row (rule 1); a client value is never read. Tokens: 32 random bytes, only the SHA-256 is
// stored and nothing logs them. The accept side (by the joining person, before any company) lives in
// src/lib/auth/accounts/joining.ts.
import type { UserRole } from "@prisma/client";

import { recordAuditLog } from "@/lib/audit";
import { randomToken, sha256Hex } from "@/lib/auth/accounts/crypto-util";
import { sendAccountMailQuietly } from "@/lib/auth/accounts/mailer";
import { sanitizeMailDisplayName } from "@/lib/auth/accounts/invite-mail";
import { canGrantRole, joinLinkRoleAllowed } from "@/lib/auth/member-rules";
import { activeMemberWithEmail } from "@/lib/auth/accounts/memberships";
import { roleLabels } from "@/lib/auth/roles";
import { requireCompanyId } from "@/lib/db/company-context";
import { prisma } from "@/lib/prisma";
import { tokenLinkPath } from "@/lib/auth/token-links";

export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
// Wave 1 (plan 9, Resend deferred): nothing is mailed yet, so the answer says the invite exists and the Admin sends the link.
export const INVITE_SENT_MESSAGE = "Invite created. Copy its link and send it to the person.";
export const JOIN_LINK_DEFAULT_DAYS = 7;
export const JOIN_LINK_MAX_DAYS = 14; // Sentinel B2-09: a shared link is a standing credential; two weeks at most
export const INVITE_PAGE = "/invite";
export const JOIN_PAGE = "/join";

export type InviteActor = { membershipId: string; role: UserRole; name: string };

export class InviteRuleError extends Error {
  constructor(message: string, public status: 400 | 403 | 404 | 409, public details?: { code: string; employeeId: string; role: UserRole }) { super(message); }
}

export const ALREADY_MEMBER_CODE = "ALREADY_MEMBER";

/**
 * Email invite (rule 2 checked here). Resend = a new invite that revokes the open one for the same address. The
 * caller answers INVITE_SENT_MESSAGE whether or not the address has an account anywhere.
 * Bore (block 4): an address that is already an ACTIVE member of this company is refused up front (409, nothing
 * sent, no invite row) with that member's Employees row, since a role is changed there, not by a new invite. This
 * names only someone the inviter can already see in their own Employees list; other companies are never read.
 */
/** emailSent is false only when the invite email could not be sent (the invite and its link are still good). */
export type CreatedInvite = { linkPath: string; expiresAt: Date; emailSent: boolean };

/**
 * Wave 1 (plan 9): returns the link (shown once to the Admin or Manager who made it, who copies it to the person; only its hash is stored) or
 * null when nothing was created (a live invite above the actor's reach was kept). The mail interface still gets the same message (a stub until Resend).
 */
export async function createInvite(actor: InviteActor, email: string, role: UserRole, now = new Date()): Promise<CreatedInvite | null> {
  const companyId = requireCompanyId("createInvite");
  if (!canGrantRole(actor.role, role, companyId)) throw new InviteRuleError("You cannot invite someone with this role.", 403);
  const member = await activeMemberWithEmail(companyId, email);
  if (member) {
    throw new InviteRuleError(
      `${member.fullName || email} is already a member as ${roleLabels[member.role]}. Change their role from their Employees row instead.`,
      409, { code: ALREADY_MEMBER_CODE, employeeId: member.id, role: member.role }
    );
  }
  const token = randomToken(32);
  const expiresAt = new Date(now.getTime() + INVITE_TTL_MS);
  const company = await prisma.$transaction(async (tx) => {
    // Resend replaces the open invite for this address only when this actor may grant its role (Sentinel B2-05).
    // A live invite above the actor's reach (a Manager re-inviting someone an Admin invited as Manager) is kept and
    // nothing is sent; the caller still answers the same 202. An expired one is dead and is always replaced.
    const open = await tx.userInvite.findFirst({ where: { email, acceptedAt: null, revokedAt: null }, select: { id: true, role: true, expiresAt: true } });
    if (open && open.expiresAt > now && !canGrantRole(actor.role, open.role, companyId)) return null;
    const revoked = open ? await tx.userInvite.updateMany({ where: { id: open.id }, data: { revokedAt: now } }) : { count: 0 };
    const invite = await tx.userInvite.create({ data: { email, role, tokenHash: sha256Hex(token), expiresAt, createdById: actor.membershipId }, select: { id: true } });
    await recordAuditLog({
      db: tx, module: "employees", entityType: "invite", entityId: invite.id, action: revoked.count > 0 ? "invite_resent" : "invite_created",
      description: `Invited a ${role.toLowerCase()} by email.`, after: { role, expiresAt: expiresAt.toISOString() },
      actor: { id: actor.membershipId, name: actor.name, role: actor.role }
    });
    return tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { name: true } });
  });
  if (!company) return null;
  // The mail names only this company, the inviter and the link (spec 3.3); stub until Resend is configured.
  // Names are sanitised (HTML escaped, length-capped, links stripped) before send, so subject/body helpers and a
  // future Resend provider see the same clean text.
  const linkPath = tokenLinkPath("invite", token);
  const companyName = sanitizeMailDisplayName(company.name);
  const inviterName = sanitizeMailDisplayName(actor.name);
  // S-a: the invite is already saved, so a mail failure (provider down, production mail unconfigured) must not turn into a 500 with no link.
  // The Admin gets the copy link and emailSent:false; the failure is logged by template and error class only.
  const emailSent = await sendAccountMailQuietly({ kind: "invite", to: email, companyName, inviterName, linkPath, expiresAt });
  return { linkPath, expiresAt, emailSent };
}

export async function listOpenInvites(now = new Date()) {
  return prisma.userInvite.findMany({
    where: { acceptedAt: null, revokedAt: null, expiresAt: { gt: now } },
    select: { id: true, email: true, role: true, expiresAt: true, createdAt: true },
    orderBy: { createdAt: "desc" }
  });
}

/** Revokes an open invite of this company; 404 for an unknown, used or other company's id. */
export async function revokeInvite(actor: InviteActor, inviteId: string, now = new Date()) {
  await prisma.$transaction(async (tx) => {
    const invite = await tx.userInvite.findFirst({ where: { id: inviteId, acceptedAt: null, revokedAt: null }, select: { id: true, role: true } });
    if (!invite) throw new InviteRuleError("Invite not found.", 404);
    if (!canGrantRole(actor.role, invite.role, requireCompanyId("revokeInvite"))) throw new InviteRuleError("You cannot revoke this invite.", 403);
    await tx.userInvite.update({ where: { id: invite.id }, data: { revokedAt: now } });
    await recordAuditLog({ db: tx, module: "employees", entityType: "invite", entityId: invite.id, action: "invite_revoked", description: "Revoked an invite.", actor: { id: actor.membershipId, name: actor.name, role: actor.role } });
  });
}

export type JoinLinkInput = { role: UserRole; requiresApproval: boolean; expiresInDays: number; maxUses: number | null };

/** Parses the create body; throws InviteRuleError(400) on a bad value. */
export function parseJoinLinkInput(body: Record<string, unknown> | null, role: UserRole): JoinLinkInput {
  const days = body?.expiresInDays === undefined ? JOIN_LINK_DEFAULT_DAYS : Number(body.expiresInDays);
  if (!Number.isInteger(days) || days < 1 || days > JOIN_LINK_MAX_DAYS) throw new InviteRuleError(`Expiry must be 1 to ${JOIN_LINK_MAX_DAYS} days.`, 400);
  const maxUses = body?.maxUses === undefined || body.maxUses === null ? null : Number(body.maxUses);
  if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1 || maxUses > 10_000)) throw new InviteRuleError("Maximum uses must be a whole number from 1.", 400);
  if (body?.requiresApproval !== undefined && typeof body.requiresApproval !== "boolean") throw new InviteRuleError("Approval must be on or off.", 400);
  // Wave 1: an Admin approves every person who joins by a link, so a link that joins people directly cannot be made.
  if (body?.requiresApproval === false) throw new InviteRuleError("Join links always need approval: an Admin approves everyone who joins by a link.", 400);
  return { role, requiresApproval: true, expiresInDays: days, maxUses };
}

/** Admin only (the route checks the role). Returns the token once, for the Admin to share. */
export async function createJoinLink(actor: InviteActor, input: JoinLinkInput, now = new Date()) {
  const companyId = requireCompanyId("createJoinLink");
  if (!joinLinkRoleAllowed(input.role, companyId)) throw new InviteRuleError("Join links cannot give this role.", 400);
  const token = randomToken(32);
  const expiresAt = new Date(now.getTime() + input.expiresInDays * 24 * 60 * 60 * 1000);
  const link = await prisma.$transaction(async (tx) => {
    const created = await tx.joinLink.create({
      data: { tokenHash: sha256Hex(token), role: input.role, requiresApproval: input.requiresApproval, expiresAt, maxUses: input.maxUses, createdById: actor.membershipId },
      select: { id: true, role: true, requiresApproval: true, expiresAt: true, maxUses: true, useCount: true }
    });
    await recordAuditLog({
      db: tx, module: "employees", entityType: "join_link", entityId: created.id, action: "join_link_created", description: `Created a join link for ${input.role.toLowerCase()}.`,
      after: { role: input.role, requiresApproval: input.requiresApproval, maxUses: input.maxUses, expiresAt: expiresAt.toISOString() },
      actor: { id: actor.membershipId, name: actor.name, role: actor.role }
    });
    return created;
  });
  return { ...link, path: tokenLinkPath("join", token) };
}

export async function listJoinLinks() {
  return prisma.joinLink.findMany({
    select: { id: true, role: true, requiresApproval: true, expiresAt: true, maxUses: true, useCount: true, revokedAt: true, createdAt: true },
    orderBy: { createdAt: "desc" }
  });
}

/** Revocation takes effect on the next use. 404 for an unknown or other company's id. */
export async function revokeJoinLink(actor: InviteActor, linkId: string, now = new Date()) {
  await prisma.$transaction(async (tx) => {
    const link = await tx.joinLink.findFirst({ where: { id: linkId }, select: { id: true, revokedAt: true } });
    if (!link) throw new InviteRuleError("Join link not found.", 404);
    if (link.revokedAt) return;
    await tx.joinLink.update({ where: { id: link.id }, data: { revokedAt: now } });
    await recordAuditLog({ db: tx, module: "employees", entityType: "join_link", entityId: link.id, action: "join_link_revoked", description: "Revoked a join link.", actor: { id: actor.membershipId, name: actor.name, role: actor.role } });
  });
}
