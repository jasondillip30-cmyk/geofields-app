// Wave 1 (staff-batch-plan section 9, Resend deferred): a password reset link an ADMIN generates from the Employees page and copies to the
// person. It is an ordinary PASSWORD_RESET AccountToken (so /reset-password and /api/auth/password-reset/confirm, with their
// rules, work unchanged): 32 random bytes with only the SHA-256 stored, 24 hours, single use; making it revokes every other live
// reset link of the account in the same transaction. Nothing is mailed (and nothing calls Resend). Company scoping and the
// Admin check are done by the caller (members.ts issueMemberResetLink) before this runs; this file refuses an account that
// also belongs to another company, because a reset gives whoever holds the link the whole account.
import { Prisma } from "@prisma/client";

import { rawScoped } from "@/lib/db/raw-scoped";
import type { ScopedDb } from "@/lib/db/scoped-types";
import { unscopedPrisma } from "@/lib/db/unscoped";
import { randomToken, sha256Hex } from "@/lib/auth/accounts/crypto-util";
import { tokenLinkPath } from "@/lib/auth/token-links";

// Raw SQL binds a Date as timestamptz and the column is timestamp(3) (UTC by convention); the cast makes the stored value UTC whatever the session time zone is.
const utc = (date: Date) => Prisma.sql`(${date.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

export const ADMIN_RESET_TTL_MS = 24 * 60 * 60 * 1000;

export type AdminResetIssue = { ok: true; linkPath: string; expiresAt: Date; revokedOtherLinks: number } | { ok: false; reason: "no_account" | "shared_account" };

/**
 * Sentinel S3: runs INSIDE the caller's company-scoped transaction (`tx`), the same one that writes the audit row, so the token and its
 * audit row commit or roll back together: a failed audit insert can never leave a live reset link (and does not revoke the old one).
 * The account is reached only through the membership row, read with the company filter of the request (rawScoped ${company()}), and the
 * token insert is itself `INSERT ... SELECT` from that membership with the company filter, so it cannot name another company's
 * member. The shared-account check reads other companies' membership rows (a plain read, no lock) outside the scoped client.
 */
export async function issueAdminResetLink(tx: ScopedDb, membershipId: string, now = new Date()): Promise<AdminResetIssue> {
  const [account] = await rawScoped<Array<{ id: string; companyId: string; disabledAt: Date | null }>>(tx, "admin reset link: account", (company) => Prisma.sql`
    SELECT a."id" AS "id", u."companyId" AS "companyId", a."disabledAt" AS "disabledAt"
    FROM "User" u JOIN "Account" a ON a."id" = u."accountId"
    WHERE u."id" = ${membershipId} AND ${company("u")}`);
  if (!account || account.disabledAt) return { ok: false, reason: "no_account" };
  // A person who also belongs to another company is not reset from here: the link would open that company too.
  const elsewhere = await unscopedPrisma.user.count({ where: { accountId: account.id, companyId: { not: account.companyId }, status: { not: "REMOVED" } } });
  if (elsewhere > 0) return { ok: false, reason: "shared_account" };
  const token = randomToken(32);
  const expiresAt = new Date(now.getTime() + ADMIN_RESET_TTL_MS);
  const revoked = await rawScoped<Array<{ id: string }>>(tx, "admin reset link: revoke other links", (company) => Prisma.sql`
    UPDATE "AccountToken" SET "revokedAt" = ${utc(now)}
    WHERE "accountId" = ${account.id} AND "kind" = 'PASSWORD_RESET'::"AccountTokenKind" AND "usedAt" IS NULL AND "revokedAt" IS NULL
      AND EXISTS (SELECT 1 FROM "User" u WHERE u."id" = ${membershipId} AND u."accountId" = ${account.id} AND ${company("u")})
    RETURNING "id"`);
  const created = await rawScoped<Array<{ id: string }>>(tx, "admin reset link: create token", (company) => Prisma.sql`
    INSERT INTO "AccountToken" ("id", "kind", "accountId", "email", "linkTokenHash", "sentAt", "expiresAt")
    SELECT ${`c${randomToken(16)}`}, 'PASSWORD_RESET'::"AccountTokenKind", a."id", a."email", ${sha256Hex(token)}, ${utc(now)}, ${utc(expiresAt)}
    FROM "User" u JOIN "Account" a ON a."id" = u."accountId"
    WHERE u."id" = ${membershipId} AND ${company("u")} AND a."disabledAt" IS NULL
    RETURNING "id"`);
  if (created.length !== 1) return { ok: false, reason: "no_account" };
  return { ok: true, linkPath: tokenLinkPath("reset", token), expiresAt, revokedOtherLinks: revoked.length };
}
