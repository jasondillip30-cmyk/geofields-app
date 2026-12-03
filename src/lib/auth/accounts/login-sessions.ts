// LoginSession rows (spec 1, 3.2): one per issued token (`jti`). Logout, company switch, removal and "log out
// everywhere" revoke rows; the per-request check requires a live row.
import type { Prisma } from "@prisma/client";

import { SESSION_TTL_SECONDS } from "@/lib/auth/session-config";
import { accountSessionVersionBump } from "@/lib/auth/session-version";
import { unscopedPrisma } from "@/lib/db/unscoped";

export type Amr = "pwd" | "totp" | "google";
type Db = Pick<Prisma.TransactionClient, "loginSession">;

export async function createLoginSession(input: { accountId: string; membershipId: string | null; amr: Amr[]; now?: Date; db?: Db }) {
  const now = input.now ?? new Date();
  const db = input.db ?? unscopedPrisma;
  return db.loginSession.create({
    data: { accountId: input.accountId, membershipId: input.membershipId, amr: [...new Set(input.amr)], expiresAt: new Date(now.getTime() + SESSION_TTL_SECONDS * 1000) },
    select: { id: true, accountId: true, membershipId: true, amr: true, expiresAt: true }
  });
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
