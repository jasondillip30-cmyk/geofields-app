// LoginSession rows (spec 1, 3.2): one per issued token (`jti`). Logout, company switch, removal and "log out
// everywhere" revoke rows; the per-request check requires a live row.
import type { Prisma } from "@prisma/client";

import { SESSION_TTL_SECONDS } from "@/lib/auth/session-config";
import type { SessionAmr } from "@/lib/auth/session-types";
import { accountSessionVersionBump } from "@/lib/auth/session-version";
import { unscopedPrisma } from "@/lib/db/unscoped";

export type Amr = SessionAmr;
type Db = Pick<Prisma.TransactionClient, "loginSession">;

export async function createLoginSession(input: { accountId: string; membershipId: string | null; amr: Amr[]; now?: Date; db?: Db; random?: () => number }) {
  const now = input.now ?? new Date();
  const db = input.db ?? unscopedPrisma;
  const row = await db.loginSession.create({
    data: { accountId: input.accountId, membershipId: input.membershipId, amr: [...new Set(input.amr)], expiresAt: new Date(now.getTime() + SESSION_TTL_SECONDS * 1000) },
    select: { id: true, accountId: true, membershipId: true, amr: true, expiresAt: true }
  });
  if (!input.db && (input.random ?? Math.random)() < LOGIN_SESSION_PRUNE.chance) await pruneLoginSessions();
  return row;
}

/** Sentinel should-fix 7 (finding 12): dead rows are deleted a day after they expired or were revoked. */
export const LOGIN_SESSION_PRUNE = { keepMs: 24 * 60 * 60 * 1000, batch: 200, chance: 0.05 } as const;

/**
 * Deletes LoginSession rows that expired or were revoked more than a day ago, at most `limit` per call (no cron: a
 * few percent of new sessions run it). Such a row can no longer pass the per-request check either way; the day
 * keeps recent ones for troubleshooting. Never fails a sign-in (returns 0).
 */
export async function pruneLoginSessions(limit: number = LOGIN_SESSION_PRUNE.batch): Promise<number> {
  try {
    const before = new Date(Date.now() - LOGIN_SESSION_PRUNE.keepMs);
    const dead = await unscopedPrisma.loginSession.findMany({
      where: { OR: [{ expiresAt: { lt: before } }, { revokedAt: { lt: before } }] },
      select: { id: true },
      orderBy: { createdAt: "asc" },
      take: limit
    });
    if (dead.length === 0) return 0;
    return (await unscopedPrisma.loginSession.deleteMany({ where: { id: { in: dead.map((r) => r.id) } } })).count;
  } catch {
    return 0; // housekeeping only
  }
}

export async function revokeLoginSession(id: string, db: Db = unscopedPrisma) {
  await db.loginSession.updateMany({ where: { id, revokedAt: null }, data: { revokedAt: new Date() } });
}

/** Removal / deactivation of one membership ends only that membership's sessions. */
export async function revokeMembershipSessions(membershipId: string, db: Db = unscopedPrisma) {
  return (await db.loginSession.updateMany({ where: { membershipId, revokedAt: null }, data: { revokedAt: new Date() } })).count;
}

/** "Log out everywhere": every session of the person, in every company (rows revoked and `sv` bumped). */
export async function logoutEverywhere(accountId: string) {
  await unscopedPrisma.$transaction(async (tx) => {
    await tx.loginSession.updateMany({ where: { accountId, revokedAt: null }, data: { revokedAt: new Date() } });
    await tx.account.update({ where: { id: accountId }, data: { ...accountSessionVersionBump("logout_everywhere") } });
  });
}

export class SessionIssueError extends Error {}

/**
 * The data a new company session is signed with (spec 3.2): inserts the LoginSession row (its id is the token's
 * `jti`) for a usable membership of an existing, enabled account, and returns the current counters. The caller
 * (session.ts signSessionToken) signs it. Refuses a membership that is not ACTIVE + isActive or has no account.
 */
export async function issueLoginSession(input: { membershipId: string; amr: Amr[]; accountId?: string; now?: Date }) {
  const membership = await unscopedPrisma.user.findUnique({
    where: { id: input.membershipId },
    select: {
      id: true, companyId: true, role: true, fullName: true, status: true, isActive: true, sessionVersion: true,
      account: { select: { id: true, email: true, sessionVersion: true, disabledAt: true } }
    }
  });
  if (!membership?.account || membership.account.disabledAt || membership.status !== "ACTIVE" || !membership.isActive ||
    (input.accountId !== undefined && membership.account.id !== input.accountId)) {
    throw new SessionIssueError("Membership cannot sign in.");
  }
  const row = await createLoginSession({ accountId: membership.account.id, membershipId: membership.id, amr: input.amr, now: input.now });
  return {
    jti: row.id,
    accountId: membership.account.id,
    membershipId: membership.id,
    companyId: membership.companyId,
    sv: membership.account.sessionVersion,
    msv: membership.sessionVersion,
    amr: row.amr as Amr[],
    email: membership.account.email,
    name: membership.fullName,
    role: membership.role
  };
}

/**
 * An `account` session (spec 3.2: signed in, no company): a LoginSession row with no membership, for an existing,
 * enabled account. Used for the company picker, "ask for an invite" and email verification.
 */
export async function issueAccountLoginSession(input: { accountId: string; amr: Amr[]; now?: Date }) {
  const account = await unscopedPrisma.account.findUnique({
    where: { id: input.accountId },
    select: { id: true, email: true, firstName: true, surname: true, sessionVersion: true, disabledAt: true, emailVerifiedAt: true }
  });
  if (!account || account.disabledAt) throw new SessionIssueError("Account cannot sign in.");
  const row = await createLoginSession({ accountId: account.id, membershipId: null, amr: input.amr, now: input.now });
  return {
    jti: row.id,
    accountId: account.id,
    sv: account.sessionVersion,
    amr: row.amr as Amr[],
    email: account.email,
    name: `${account.firstName} ${account.surname}`.trim(),
    ev: account.emailVerifiedAt !== null
  };
}

/**
 * Spec 3.2, the per-request check: one indexed read of LoginSession joined to its account, membership and company.
 * The caller compares it with the token's claims; nothing here trusts the token.
 */
export async function loadLoginSessionForCheck(jti: string) {
  return unscopedPrisma.loginSession.findUnique({
    where: { id: jti },
    select: {
      id: true, accountId: true, membershipId: true, amr: true, expiresAt: true, revokedAt: true,
      account: { select: { id: true, email: true, firstName: true, surname: true, sessionVersion: true, disabledAt: true, totpEnrolledAt: true, emailVerifiedAt: true } },
      membership: {
        select: {
          id: true, accountId: true, companyId: true, role: true, fullName: true, status: true, isActive: true, sessionVersion: true,
          company: { select: { status: true } }
        }
      }
    }
  });
}
