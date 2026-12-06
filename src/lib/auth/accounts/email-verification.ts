// Email verification (spec 3.1): one AccountToken(VERIFY_EMAIL) row carries a 6-digit code and a link token.
// Code: crypto.randomInt, stored as HMAC-SHA256(VERIFY_CODE_PEPPER, rowId|code); link: 32 random bytes, SHA-256
// stored. 15 minutes, single use, a new send revokes the previous row, at most 5 tries per row (reserved before
// comparing, so parallel guesses cannot exceed it), re-send at most once per 60 s and 5 per hour per account.
// The verifying browser's signup ticket (httpOnly cookie) must match ticketHash, or the person must already be
// signed in to this account with its password ("owner proven"); otherwise the password is cleared and a new one is
// set at that step (setPasswordAfterVerification). One generic failure for everything. Per-IP and per-account-across-rows limits
// (vi:, vc:) live in the login throttle (spec 3.1) and are wired with the routes.
import { createHmac, randomInt, randomUUID } from "node:crypto";

import { unscopedPrisma } from "@/lib/db/unscoped";
import { recordAccountEvent } from "@/lib/auth/accounts/events";
import { randomToken, safeEqual, sha256Hex } from "@/lib/auth/accounts/crypto-util";
import { runAfterResponse } from "@/lib/after-response";
import { sendAccountMailQuietly } from "@/lib/auth/accounts/mailer";
import { resolveAuthSecretValue } from "@/lib/auth/secret";
import { accountSessionVersionBump } from "@/lib/auth/session-version";

export const VERIFY_TTL_MS = 15 * 60 * 1000;
export const VERIFY_MAX_ATTEMPTS = 5;
export const VERIFY_RESEND_GAP_MS = 60 * 1000;
export const VERIFY_MAX_PER_HOUR = 5;
export const VERIFY_FAILURE_MESSAGE = "That code is not valid or has expired.";

function pepper() {
  const configured = (process.env.VERIFY_CODE_PEPPER || "").trim();
  if (configured) return configured;
  if (process.env.NODE_ENV === "production") throw new Error("Missing VERIFY_CODE_PEPPER.");
  return createHmac("sha256", resolveAuthSecretValue()).update("geofields-dev-verify-pepper").digest("hex");
}

const codeHash = (rowId: string, code: string) => createHmac("sha256", pepper()).update(`${rowId}|${code}`).digest("hex");

export type IssueResult = { ok: true } | { ok: false; reason: "too_soon" | "too_many" | "no_account" | "already_verified" };

export async function issueEmailVerification(accountId: string, options: { ticket?: string | null; now?: Date } = {}): Promise<IssueResult> {
  const now = options.now ?? new Date();
  const account = await unscopedPrisma.account.findUnique({ where: { id: accountId }, select: { email: true, emailVerifiedAt: true, disabledAt: true } });
  if (!account || account.disabledAt) return { ok: false, reason: "no_account" };
  if (account.emailVerifiedAt) return { ok: false, reason: "already_verified" };
  const recent = await unscopedPrisma.accountToken.findMany({
    where: { accountId, kind: "VERIFY_EMAIL", sentAt: { gt: new Date(now.getTime() - 60 * 60 * 1000) } },
    select: { sentAt: true },
    orderBy: { sentAt: "desc" }
  });
  if (recent[0] && now.getTime() - recent[0].sentAt.getTime() < VERIFY_RESEND_GAP_MS) return { ok: false, reason: "too_soon" };
  if (recent.length >= VERIFY_MAX_PER_HOUR) return { ok: false, reason: "too_many" };

  const id = randomUUID();
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  const linkToken = randomToken(32);
  const expiresAt = new Date(now.getTime() + VERIFY_TTL_MS);
  await unscopedPrisma.$transaction(async (tx) => {
    await tx.accountToken.updateMany({ where: { accountId, kind: "VERIFY_EMAIL", usedAt: null, revokedAt: null }, data: { revokedAt: now } });
    await tx.accountToken.create({
      data: {
        id, kind: "VERIFY_EMAIL", accountId, email: account.email, linkTokenHash: sha256Hex(linkToken), codeHash: codeHash(id, code),
        ticketHash: options.ticket ? sha256Hex(options.ticket) : null, sentAt: now, expiresAt
      }
    });
  });
  // M1: a mail failure must not change the answer (it would show which addresses have an unverified account). Same quiet send as password reset.
  // M1: a mail failure must not change the answer. Frankie should-fix: send after the response so a slow or timed-out
  // Resend call cannot show which addresses get mail (same pattern as password reset).
  runAfterResponse("verify_email", () => sendAccountMailQuietly({ kind: "verify_email", to: account.email, code, linkPath: `/verify-email/link?token=${linkToken}`, expiresAt }));
  return { ok: true };
}

export type VerifyResult = { ok: true; accountId: string; requiresNewPassword: boolean } | { ok: false };

/** Proof, besides the code, that the verifier set the current password: a password session of that same account. */
export type VerifyOwnerProof = { signedInAccountId?: string | null };

async function finish(row: { id: string; accountId: string; ticketHash: string | null }, ticket: string | null | undefined, now: Date, proof: VerifyOwnerProof = {}): Promise<VerifyResult> {
  const ticketOk = (!!row.ticketHash && !!ticket && safeEqual(row.ticketHash, sha256Hex(ticket))) || (!!proof.signedInAccountId && proof.signedInAccountId === row.accountId);
  const claimed = await unscopedPrisma.$transaction(async (tx) => {
    const used = await tx.accountToken.updateMany({ where: { id: row.id, usedAt: null, revokedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
    if (used.count !== 1) return false;
    if (ticketOk) {
      await tx.account.update({ where: { id: row.accountId }, data: { emailVerifiedAt: now } });
    } else {
      // Verified from another browser (or by the real owner of an address someone else typed): the password chosen
      // at signup does not survive. It is cleared now and every session ends; the person sets a new one next.
      await tx.account.update({ where: { id: row.accountId }, data: { emailVerifiedAt: now, passwordHash: null, ...accountSessionVersionBump("password") } });
      await tx.loginSession.updateMany({ where: { accountId: row.accountId, revokedAt: null }, data: { revokedAt: now } });
    }
    return true;
  });
  if (!claimed) return { ok: false };
  await recordAccountEvent(row.accountId, "email_verified", { details: { sameBrowser: ticketOk } });
  return { ok: true, accountId: row.accountId, requiresNewPassword: !ticketOk };
}

/** Code path: the account is known (signed-in `verify` token or signup ticket). */
export async function verifyEmailCode(accountId: string, code: unknown, ticket?: string | null, now = new Date(), proof: VerifyOwnerProof = {}): Promise<VerifyResult> {
  const row = await unscopedPrisma.accountToken.findFirst({
    where: { accountId, kind: "VERIFY_EMAIL", usedAt: null, revokedAt: null, expiresAt: { gt: now } },
    orderBy: { sentAt: "desc" },
    select: { id: true, accountId: true, codeHash: true, ticketHash: true }
  });
  if (!row || !row.codeHash) return { ok: false };
  // Reserve the attempt before comparing: at most 5 comparisons per row, even in parallel.
  const reserved = await unscopedPrisma.accountToken.updateMany({ where: { id: row.id, attempts: { lt: VERIFY_MAX_ATTEMPTS }, usedAt: null, revokedAt: null }, data: { attempts: { increment: 1 } } });
  if (reserved.count !== 1) return { ok: false };
  if (typeof code !== "string" || !/^\d{6}$/.test(code) || !safeEqual(row.codeHash, codeHash(row.id, code))) return { ok: false };
  return finish(row, ticket, now, proof);
}

/** Link path: the token identifies the row. */
export async function verifyEmailLink(token: unknown, ticket?: string | null, now = new Date(), proof: VerifyOwnerProof = {}): Promise<VerifyResult> {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return { ok: false };
  const row = await unscopedPrisma.accountToken.findUnique({ where: { linkTokenHash: sha256Hex(token) }, select: { id: true, accountId: true, kind: true, ticketHash: true, usedAt: true, revokedAt: true, expiresAt: true, attempts: true } });
  if (!row || row.kind !== "VERIFY_EMAIL" || row.usedAt || row.revokedAt || row.expiresAt <= now || row.attempts >= VERIFY_MAX_ATTEMPTS) return { ok: false };
  return finish(row, ticket, now, proof);
}

/**
 * Re-send (spec 3.1): a fresh code. The signup ticket carries over only when this browser's ticket matches the live
 * row it replaces (the same browser that signed up); otherwise the new row has no ticket.
 */
export async function resendEmailVerification(accountId: string, ticket: string | null, now = new Date()): Promise<IssueResult> {
  const live = await unscopedPrisma.accountToken.findFirst({
    where: { accountId, kind: "VERIFY_EMAIL", usedAt: null, revokedAt: null },
    orderBy: { sentAt: "desc" },
    select: { ticketHash: true }
  });
  const keep = !!ticket && !!live?.ticketHash && safeEqual(live.ticketHash, sha256Hex(ticket));
  return issueEmailVerification(accountId, { ticket: keep ? ticket : null, now });
}

/**
 * The step after a verification that cleared the password (no matching ticket): sets the new one. Only while the
 * account still has no password and its session version is the one the verification left (so a stale or replayed
 * step cannot overwrite a password set since). Bumps the version again. Returns false when the step is stale.
 */
export async function setPasswordAfterVerification(accountId: string, expectedSv: number, passwordHash: string): Promise<boolean> {
  const updated = await unscopedPrisma.account.updateMany({
    where: { id: accountId, sessionVersion: expectedSv, passwordHash: null, disabledAt: null, emailVerifiedAt: { not: null } },
    data: { passwordHash, ...accountSessionVersionBump("password") }
  });
  if (updated.count !== 1) return false;
  await recordAccountEvent(accountId, "password_changed", { details: { after: "email_verification" } });
  return true;
}

export async function accountSessionVersionOf(accountId: string) {
  return (await unscopedPrisma.account.findUnique({ where: { id: accountId }, select: { sessionVersion: true } }))?.sessionVersion ?? null;
}
