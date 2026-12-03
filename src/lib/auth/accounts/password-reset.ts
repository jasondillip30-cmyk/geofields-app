// Password reset (spec 3.1, AccountToken kind PASSWORD_RESET). Link only (no code): 32 random bytes, SHA-256
// stored, 30 minutes, single use; a new request revokes the previous open link; at most one mail per 60 s and 5 per
// hour per account. The request answers the same whether or not the address has an account (the route returns one
// 202 for everything). Confirm sets the new password (spec rules), marks the email verified (the link proves the
// mailbox), bumps Account.sessionVersion, revokes every LoginSession and every other open reset link, and writes
// AccountEvent + a security notice. 2FA settings are untouched: the next sign-in still asks for the code.
// Sentinel B2-03: the request must not reveal whether an account exists, so the route runs requestPasswordReset
// after the response (lookup, issue and send alike), and a mail provider error is caught here and never surfaces.
import { unscopedPrisma } from "@/lib/db/unscoped";
import { recordAccountEvent } from "@/lib/auth/accounts/events";
import { randomToken, sha256Hex } from "@/lib/auth/accounts/crypto-util";
import { getAccountMailer, type AccountMail } from "@/lib/auth/accounts/mailer";
import { runAfterResponse } from "@/lib/after-response";
import { hashAccountPassword } from "@/lib/auth/accounts/passwords";
import { accountSessionVersionBump } from "@/lib/auth/session-version";
import { tokenLinkPath } from "@/lib/auth/token-links";

export const RESET_TTL_MS = 30 * 60 * 1000;
export const RESET_GAP_MS = 60 * 1000;
export const RESET_MAX_PER_HOUR = 5;
export const RESET_REQUEST_MESSAGE = "If an account uses this address, we sent a link to reset the password.";
export const RESET_FAILURE_MESSAGE = "This reset link is not valid or has expired.";
export const RESET_PAGE = "/reset-password";

export type ResetRequestOutcome = "sent" | "send_failed" | "no_account" | "too_soon" | "too_many";

/** Sends without throwing: a provider error is logged by mail kind and error class only (never the link). */
async function sendQuietly(mail: AccountMail): Promise<boolean> {
  try {
    await getAccountMailer().send(mail);
    return true;
  } catch (error) {
    console.error(`[password-reset] ${mail.kind} mail failed (${error instanceof Error ? error.name : typeof error})`);
    return false;
  }
}

/** Issues and mails a reset link. The caller answers RESET_REQUEST_MESSAGE whatever the outcome. */
export async function requestPasswordReset(email: string, options: { ip?: string | null; now?: Date } = {}): Promise<ResetRequestOutcome> {
  const now = options.now ?? new Date();
  const account = await unscopedPrisma.account.findUnique({ where: { email }, select: { id: true, email: true, disabledAt: true } });
  if (!account || account.disabledAt) return "no_account";
  const recent = await unscopedPrisma.accountToken.findMany({
    where: { accountId: account.id, kind: "PASSWORD_RESET", sentAt: { gt: new Date(now.getTime() - 60 * 60 * 1000) } },
    select: { sentAt: true },
    orderBy: { sentAt: "desc" }
  });
  if (recent[0] && now.getTime() - recent[0].sentAt.getTime() < RESET_GAP_MS) return "too_soon";
  if (recent.length >= RESET_MAX_PER_HOUR) return "too_many";
  const token = randomToken(32);
  const expiresAt = new Date(now.getTime() + RESET_TTL_MS);
  await unscopedPrisma.$transaction(async (tx) => {
    await tx.accountToken.updateMany({ where: { accountId: account.id, kind: "PASSWORD_RESET", usedAt: null, revokedAt: null }, data: { revokedAt: now } });
    await tx.accountToken.create({ data: { kind: "PASSWORD_RESET", accountId: account.id, email: account.email, linkTokenHash: sha256Hex(token), sentAt: now, expiresAt } });
  });
  return (await sendQuietly({ kind: "password_reset", to: account.email, linkPath: tokenLinkPath("reset", token), expiresAt })) ? "sent" : "send_failed";
}

export type ResetConfirmResult = { ok: true; accountId: string } | { ok: false };

const TOKEN_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/**
 * Uses the link and sets the password. `newPassword` must already pass passwordProblem (the route answers that 400
 * first; hashAccountPassword re-checks). One generic failure for an unknown, used, revoked, expired or disabled case.
 */
export async function confirmPasswordReset(token: unknown, newPassword: string, options: { ip?: string | null; now?: Date } = {}): Promise<ResetConfirmResult> {
  const now = options.now ?? new Date();
  if (typeof token !== "string" || !TOKEN_SHAPE.test(token)) return { ok: false };
  // Look the link up before the bcrypt work (Sentinel B2-08): a stream of made-up tokens costs one indexed read each,
  // not a password hash. The single-use update below re-checks the same conditions inside the transaction.
  const row = await unscopedPrisma.accountToken.findUnique({ where: { linkTokenHash: sha256Hex(token) }, select: { id: true, kind: true, accountId: true, usedAt: true, revokedAt: true, expiresAt: true } });
  if (!row || row.kind !== "PASSWORD_RESET" || row.usedAt || row.revokedAt || row.expiresAt <= now) return { ok: false };
  const passwordHash = await hashAccountPassword(newPassword);
  const done = await unscopedPrisma.$transaction(async (tx) => {
    // Scout F1: a link (an Admin's, or one made before the person was deactivated) does not work for someone who is deactivated: they
    // have a membership with status ACTIVE but isActive false, and none in good standing. Checked before the link is used up, so
    // nothing changes and the link stays as it was (it expires, or an Admin revokes it by making a new one once they are active again).
    const [standing, deactivated] = await Promise.all([
      tx.user.count({ where: { accountId: row.accountId, status: "ACTIVE", isActive: true } }),
      tx.user.count({ where: { accountId: row.accountId, status: "ACTIVE", isActive: false } })
    ]);
    if (deactivated > 0 && standing === 0) return null;
    const used = await tx.accountToken.updateMany({ where: { id: row.id, usedAt: null, revokedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
    if (used.count !== 1) return null;
    const account = await tx.account.findUnique({ where: { id: row.accountId }, select: { email: true, disabledAt: true, emailVerifiedAt: true } });
    if (!account || account.disabledAt) return null;
    await tx.account.update({
      where: { id: row.accountId },
      data: { passwordHash, emailVerifiedAt: account.emailVerifiedAt ?? now, ...accountSessionVersionBump("password") }
    });
    await tx.loginSession.updateMany({ where: { accountId: row.accountId, revokedAt: null }, data: { revokedAt: now } });
    await tx.accountToken.updateMany({ where: { accountId: row.accountId, kind: "PASSWORD_RESET", usedAt: null, revokedAt: null }, data: { revokedAt: now } });
    // Wave 1 (Sentinel block 8 should-fix, as 07d1670): the reset filled emailVerifiedAt, so a verification code or link still
    // live from before must not outlive it (finish() could otherwise clear the password just set).
    if (!account.emailVerifiedAt) await tx.accountToken.updateMany({ where: { accountId: row.accountId, kind: "VERIFY_EMAIL", usedAt: null, revokedAt: null }, data: { revokedAt: now } });
    return account.email;
  });
  if (!done) return { ok: false };
  await recordAccountEvent(row.accountId, "password_reset", { ip: options.ip });
  runAfterResponse("password reset notice", () => sendQuietly({ kind: "security_notice", to: done, event: "password_changed" }));
  return { ok: true, accountId: row.accountId };
}
