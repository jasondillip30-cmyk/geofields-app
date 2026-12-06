// Authenticator-app 2FA (spec 3.1). Enrolment: the pending secret travels in a short-lived signed ticket (the
// secret inside is AES-GCM encrypted), so nothing is written until the first code is confirmed. The ticket is bound
// to the enrolling session (`jti`) and signed with its own key; enrolment needs a verified email (proof of the
// mailbox, Sentinel must-fix 3), so a password alone cannot claim an Admin's second factor. Confirm, disable,
// and use of a recovery code bump Account.sessionVersion (all sessions end; the caller issues a fresh one),
// write AccountEvent and send a security notice. TOTP steps are single use (totpLastStep).
import { SignJWT, jwtVerify } from "jose";

import { recordAccountEvent } from "@/lib/auth/accounts/events";
import { runAfterResponse } from "@/lib/after-response";
import { sendAccountMailQuietly } from "@/lib/auth/accounts/mailer";
import { accountHasTotpRequiredMembership } from "@/lib/auth/accounts/memberships";
import { consumeRecoveryCode, replaceRecoveryCodes } from "@/lib/auth/accounts/recovery-codes";
import { decryptTotpSecret, encryptTotpSecret, generateTotpSecret, otpauthUri, verifyTotp } from "@/lib/auth/accounts/totp";
import { purposeKey } from "@/lib/auth/purpose-keys";
import { accountSessionVersionBump } from "@/lib/auth/session-version";
import { unscopedPrisma } from "@/lib/db/unscoped";

const ENROLL_TTL_SECONDS = 10 * 60;
const ENROLL_TYP = "totp_enroll";

export class EmailVerificationRequiredError extends Error {}

/** `sessionJti`: the LoginSession of the enrolling browser; only that session can confirm. */
export async function beginTotpEnrollment(accountId: string, sessionJti: string) {
  const account = await unscopedPrisma.account.findUnique({ where: { id: accountId }, select: { email: true, totpEnrolledAt: true, disabledAt: true, emailVerifiedAt: true } });
  if (!account || account.disabledAt) throw new Error("Account not available.");
  if (account.totpEnrolledAt) return { alreadyEnrolled: true as const };
  if (!account.emailVerifiedAt) throw new EmailVerificationRequiredError("Verify your email before setting up an authenticator.");
  const secret = generateTotpSecret();
  const ticket = await new SignJWT({ typ: ENROLL_TYP, accountId, jti: sessionJti, enc: encryptTotpSecret(secret) })
    .setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime(`${ENROLL_TTL_SECONDS}s`).sign(purposeKey("totp-enroll"));
  // The secret and URI go to the enrolling browser only (QR code); never log them.
  return { alreadyEnrolled: false as const, ticket, secret, otpauthUri: otpauthUri(secret, account.email) };
}

/** Returns the 10 new recovery codes (show once) or null for a wrong code / bad ticket. */
export async function confirmTotpEnrollment(accountId: string, sessionJti: string, ticket: string, code: string, now = Date.now()): Promise<string[] | null> {
  let enc: string;
  try {
    const { payload } = await jwtVerify(ticket, purposeKey("totp-enroll"), { algorithms: ["HS256"], requiredClaims: ["exp"] });
    if (payload.typ !== ENROLL_TYP || payload.accountId !== accountId || payload.jti !== sessionJti || typeof payload.enc !== "string") return null;
    enc = payload.enc;
  } catch {
    return null;
  }
  const step = verifyTotp(decryptTotpSecret(enc), code, null, now);
  if (step === null) return null;
  const codes = await unscopedPrisma.$transaction(async (tx) => {
    const updated = await tx.account.updateMany({
      where: { id: accountId, totpEnrolledAt: null, disabledAt: null, emailVerifiedAt: { not: null } },
      data: { totpSecretEnc: enc, totpEnrolledAt: new Date(now), totpLastStep: step, ...accountSessionVersionBump("2fa") }
    });
    if (updated.count !== 1) return null;
    await tx.loginSession.updateMany({ where: { accountId, revokedAt: null }, data: { revokedAt: new Date(now) } });
    return replaceRecoveryCodes(accountId, tx);
  });
  if (!codes) return null;
  await afterChange(accountId, "2fa_enabled");
  return codes;
}

export type SecondFactorResult = { ok: true; method: "totp" | "recovery" } | { ok: false };

/** Login step 2 (spec 3.1): a 6-digit TOTP or a recovery code. Throttling (t:, ti:) is the caller's. */
export async function verifySecondFactor(accountId: string, code: unknown, now = Date.now()): Promise<SecondFactorResult> {
  if (typeof code !== "string") return { ok: false };
  const account = await unscopedPrisma.account.findUnique({ where: { id: accountId }, select: { totpSecretEnc: true, totpEnrolledAt: true, totpLastStep: true, disabledAt: true } });
  if (!account?.totpSecretEnc || !account.totpEnrolledAt || account.disabledAt) return { ok: false };
  const trimmed = code.trim();
  if (/^\d{6}$/.test(trimmed)) {
    const step = verifyTotp(decryptTotpSecret(account.totpSecretEnc), trimmed, account.totpLastStep, now);
    if (step === null) return { ok: false };
    // Claim the step atomically: a parallel login with the same code loses.
    const claimed = await unscopedPrisma.account.updateMany({
      where: { id: accountId, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] },
      data: { totpLastStep: step }
    });
    return claimed.count === 1 ? { ok: true, method: "totp" } : { ok: false };
  }
  const used = await unscopedPrisma.$transaction(async (tx) => {
    if (!(await consumeRecoveryCode(accountId, trimmed, tx))) return false;
    await tx.account.update({ where: { id: accountId }, data: { ...accountSessionVersionBump("2fa") } });
    return true;
  });
  if (!used) return { ok: false };
  await afterChange(accountId, "recovery_code_used");
  return { ok: true, method: "recovery" };
}

/** For /api/account/2fa and the security page: enrolled, required by a live membership, unused recovery codes left. */
export async function getTwoFactorStatus(accountId: string) {
  const [account, remaining, required] = await Promise.all([
    unscopedPrisma.account.findUnique({ where: { id: accountId }, select: { totpEnrolledAt: true } }),
    unscopedPrisma.accountRecoveryCode.count({ where: { accountId, usedAt: null } }),
    accountHasTotpRequiredMembership(accountId)
  ]);
  return { enrolled: Boolean(account?.totpEnrolledAt), required, recoveryCodesRemaining: account?.totpEnrolledAt ? remaining : 0 };
}

/** Re-auth for regenerate / disable: a current authenticator code only (not a recovery code), single use. */
export async function verifyCurrentTotp(accountId: string, code: unknown, now = Date.now()) {
  if (typeof code !== "string" || !/^\d{6}$/.test(code.trim())) return false;
  return (await verifySecondFactor(accountId, code.trim(), now)).ok;
}

export async function regenerateRecoveryCodes(accountId: string) {
  const codes = await unscopedPrisma.$transaction(async (tx) => {
    const account = await tx.account.findUnique({ where: { id: accountId }, select: { totpEnrolledAt: true } });
    if (!account?.totpEnrolledAt) return null;
    await tx.account.update({ where: { id: accountId }, data: { ...accountSessionVersionBump("2fa") } });
    return replaceRecoveryCodes(accountId, tx);
  });
  if (codes) await afterChange(accountId, "recovery_codes_regenerated");
  return codes;
}

/** Refused while any live membership is Admin or Manager (spec 3.1). */
export async function disableTotp(accountId: string): Promise<"disabled" | "required" | "not_enrolled"> {
  if (await accountHasTotpRequiredMembership(accountId)) return "required";
  const done = await unscopedPrisma.$transaction(async (tx) => {
    const updated = await tx.account.updateMany({
      where: { id: accountId, totpEnrolledAt: { not: null } },
      data: { totpSecretEnc: null, totpEnrolledAt: null, totpLastStep: null, ...accountSessionVersionBump("2fa") }
    });
    if (updated.count !== 1) return false;
    await tx.accountRecoveryCode.deleteMany({ where: { accountId } });
    return true;
  });
  if (!done) return "not_enrolled";
  await afterChange(accountId, "2fa_disabled");
  return "disabled";
}

async function afterChange(accountId: string, event: "2fa_enabled" | "2fa_disabled" | "recovery_code_used" | "recovery_codes_regenerated") {
  await recordAccountEvent(accountId, event);
  const account = await unscopedPrisma.account.findUnique({ where: { id: accountId }, select: { email: true } });
  // F-LR1: the 2FA change, the recovery codes shown, and the session must not depend on mail. Send the notice quietly after the response.
  if (account) runAfterResponse("security_notice", () => sendAccountMailQuietly({ kind: "security_notice", to: account.email, event }));
}
