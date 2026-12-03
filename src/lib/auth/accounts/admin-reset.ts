// Wave 1 (staff-batch-plan section 9, Resend deferred): a password reset link an ADMIN generates from the Employees page and copies to the
// person. It is an ordinary PASSWORD_RESET AccountToken (so /reset-password and /api/auth/password-reset/confirm, with their
// rules, work unchanged): 32 random bytes with only the SHA-256 stored, 24 hours, single use; making it revokes every other live
// reset link of the account in the same transaction. Nothing is mailed (and nothing calls Resend). Company scoping and the
// Admin check are done by the caller (members.ts issueMemberResetLink) before this runs; this file refuses an account that
// also belongs to another company, because a reset gives whoever holds the link the whole account.
import { unscopedPrisma } from "@/lib/db/unscoped";
import { randomToken, sha256Hex } from "@/lib/auth/accounts/crypto-util";
import { tokenLinkPath } from "@/lib/auth/token-links";

export const ADMIN_RESET_TTL_MS = 24 * 60 * 60 * 1000;

export type AdminResetIssue = { ok: true; linkPath: string; expiresAt: Date; revokedOtherLinks: number } | { ok: false; reason: "no_account" | "shared_account" };

export async function issueAdminResetLink(accountId: string, companyId: string, now = new Date()): Promise<AdminResetIssue> {
  const account = await unscopedPrisma.account.findUnique({ where: { id: accountId }, select: { email: true, disabledAt: true } });
  if (!account || account.disabledAt) return { ok: false, reason: "no_account" };
  // A person who also belongs to another company is not reset from here: the link would open that company too.
  const elsewhere = await unscopedPrisma.user.count({ where: { accountId, companyId: { not: companyId }, status: { not: "REMOVED" } } });
  if (elsewhere > 0) return { ok: false, reason: "shared_account" };
  const token = randomToken(32);
  const expiresAt = new Date(now.getTime() + ADMIN_RESET_TTL_MS);
  const revoked = await unscopedPrisma.$transaction(async (tx) => {
    const old = await tx.accountToken.updateMany({ where: { accountId, kind: "PASSWORD_RESET", usedAt: null, revokedAt: null }, data: { revokedAt: now } });
    await tx.accountToken.create({ data: { kind: "PASSWORD_RESET", accountId, email: account.email, linkTokenHash: sha256Hex(token), sentAt: now, expiresAt } });
    return old.count;
  });
  return { ok: true, linkPath: tokenLinkPath("reset", token), expiresAt, revokedOtherLinks: revoked };
}
