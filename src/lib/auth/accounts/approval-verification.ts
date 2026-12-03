// Wave 1 (staff-batch-plan section 9, Resend deferred): when an Admin approves a join-link signup (PENDING -> ACTIVE membership),
// that approval also marks the person's email verified. This runs INSIDE the approval's transaction (the scoped one, so it
// commits or rolls back with it) and is scoped to the approving Admin's company by construction: the account is found
// only through the membership row, and that row is read with the company filter of the current request (rawScoped's
// ${company()}), so an Admin of company A cannot verify anyone through a membership in company B (the approval itself
// already answers 404 for another company's membership, this is the second wall).
// The account tables are not reachable from the scoped client, hence raw SQL here (only this folder touches them).
// Also revokes any verification code or link still live for the account (same reason as acceptInvite / confirmPasswordReset:
// an old code used from another browser must not reach finish() and clear the password after the address is verified).
import { Prisma } from "@prisma/client";

import { rawScoped } from "@/lib/db/raw-scoped";
import type { ScopedDb } from "@/lib/db/scoped-types";

// Raw SQL binds a Date as timestamptz into timestamp(3) columns (UTC by convention): cast explicitly so the stored value is UTC whatever the session time zone.
const utc = (date: Date) => Prisma.sql`(${date.toISOString()}::timestamptz AT TIME ZONE 'UTC')`;

export type ApprovalVerification = { accountId: string; newlyVerified: boolean; revokedVerificationRows: number };

export async function verifyAccountOfApprovedMembership(tx: ScopedDb, membershipId: string, now = new Date()): Promise<ApprovalVerification | null> {
  const [membership] = await rawScoped<Array<{ accountId: string | null }>>(tx, "approval verifies email: membership", (company) => Prisma.sql`
    SELECT "accountId" FROM "User" WHERE "id" = ${membershipId} AND ${company()}`);
  if (!membership?.accountId) return null;
  const accountId = membership.accountId;
  // Re-check through the membership in the SAME statement, so the company filter is part of the write itself.
  const verified = await rawScoped<Array<{ id: string }>>(tx, "approval verifies email: account", (company) => Prisma.sql`
    UPDATE "Account" SET "emailVerifiedAt" = ${utc(now)}, "updatedAt" = ${utc(now)}
    WHERE "id" = ${accountId} AND "emailVerifiedAt" IS NULL AND "disabledAt" IS NULL
      AND EXISTS (SELECT 1 FROM "User" WHERE "id" = ${membershipId} AND "accountId" = ${accountId} AND ${company()})
    RETURNING "id"`);
  const revoked = await rawScoped<Array<{ id: string }>>(tx, "approval verifies email: revoke codes", (company) => Prisma.sql`
    UPDATE "AccountToken" SET "revokedAt" = ${utc(now)}
    WHERE "accountId" = ${accountId} AND "kind" = 'VERIFY_EMAIL'::"AccountTokenKind" AND "usedAt" IS NULL AND "revokedAt" IS NULL
      AND EXISTS (SELECT 1 FROM "User" WHERE "id" = ${membershipId} AND "accountId" = ${accountId} AND ${company()})
    RETURNING "id"`);
  return { accountId, newlyVerified: verified.length === 1, revokedVerificationRows: revoked.length };
}
