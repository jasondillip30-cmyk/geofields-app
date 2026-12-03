// Accounts (spec multi-company.md 1, 3.1): one global personal account per email. Only this folder reads or
// writes Account* rows (arch:guard 'accounts').
import { unscopedPrisma } from "@/lib/db/unscoped";
import { recordAccountEvent } from "@/lib/auth/accounts/events";
import { getAccountMailer } from "@/lib/auth/accounts/mailer";
import { hashAccountPassword } from "@/lib/auth/accounts/passwords";
import { issueEmailVerification } from "@/lib/auth/accounts/email-verification";
import { accountSessionVersionBump } from "@/lib/auth/session-version";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** trim + lowercase; null when it cannot be an account email. */
export function normaliseAccountEmail(raw: unknown): string | null {
  const email = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return email.length > 0 && email.length <= 254 && EMAIL.test(email) ? email : null;
}

export function normaliseName(raw: unknown): string | null {
  const name = typeof raw === "string" ? raw.trim().replace(/\s+/g, " ") : "";
  return name.length > 0 && name.length <= 100 ? name : null;
}

export async function findAccountForLogin(email: string) {
  return unscopedPrisma.account.findUnique({
    where: { email },
    select: { id: true, passwordHash: true, disabledAt: true, totpEnrolledAt: true, emailVerifiedAt: true, sessionVersion: true, lastMembershipId: true }
  });
}

/** The company last entered (spec 3.1 step 3); set on sign-in and on every switch. */
export async function rememberLastMembership(accountId: string, membershipId: string) {
  await unscopedPrisma.account.update({ where: { id: accountId }, data: { lastMembershipId: membershipId } });
}

export async function isAccountEmailVerified(accountId: string) {
  return Boolean((await unscopedPrisma.account.findUnique({ where: { id: accountId }, select: { emailVerifiedAt: true } }))?.emailVerifiedAt);
}

export async function getAccountLanding(accountId: string) {
  const row = await unscopedPrisma.account.findUnique({
    where: { id: accountId },
    select: { id: true, disabledAt: true, emailVerifiedAt: true, lastMembershipId: true, totpEnrolledAt: true, passwordHash: true }
  });
  if (!row) return null;
  // Block 7 (Sentinel should-fix): callers learn whether a password exists, never the hash.
  const { passwordHash, ...landing } = row;
  return { ...landing, hasPassword: Boolean(passwordHash) };
}

export async function getAccountSummary(accountId: string) {
  return unscopedPrisma.account.findUnique({
    where: { id: accountId },
    select: { id: true, email: true, firstName: true, surname: true, emailVerifiedAt: true, totpEnrolledAt: true, locale: true, phone: true, disabledAt: true }
  });
}

export type RegisterOutcome = "created" | "resent_unverified" | "notified_existing";

/**
 * Signup core (spec 3.1). The caller answers the same "Check your email" for every outcome, and every outcome pays
 * the same bcrypt work (the hash is computed first, used or not). New email: create an unverified account and send
 * the code + link, bound to this browser's signup ticket. Unverified existing: re-send a fresh code WITHOUT a ticket
 * (password unchanged; whoever verifies then has to set a new password, so a person who signed up an address they do
 * not own first cannot keep a password on it). Verified existing: nothing changes; the owner gets a "someone tried
 * to sign up" note.
 */
export async function registerAccount(input: { email: string; firstName: string; surname: string; password: string; ticket: string; ip?: string | null }): Promise<RegisterOutcome> {
  const passwordHash = await hashAccountPassword(input.password);
  const existing = await unscopedPrisma.account.findUnique({ where: { email: input.email }, select: { id: true, emailVerifiedAt: true } });
  if (existing?.emailVerifiedAt) {
    await getAccountMailer().send({ kind: "signup_existing", to: input.email });
    return "notified_existing";
  }
  if (existing) {
    await issueEmailVerification(existing.id, { ticket: null });
    return "resent_unverified";
  }
  const account = await unscopedPrisma.account.create({
    data: { email: input.email, firstName: input.firstName, surname: input.surname, passwordHash },
    select: { id: true }
  }).catch(async (error: unknown) => {
    // A parallel signup for the same address won the insert: treat it as the existing-unverified case.
    if ((error as { code?: string })?.code !== "P2002") throw error;
    return null;
  });
  if (!account) {
    const raced = await unscopedPrisma.account.findUnique({ where: { email: input.email }, select: { id: true } });
    if (raced) await issueEmailVerification(raced.id, { ticket: null });
    return "resent_unverified";
  }
  await recordAccountEvent(account.id, "signup", { ip: input.ip });
  await issueEmailVerification(account.id, { ticket: input.ticket });
  return "created";
}

export type InviteRegisterOutcome = "created_verified" | "claimed_unverified" | "exists";

/**
 * Wave 1 (staff-batch-plan section 9; Resend is deferred, invites are copied links): signup with a live invite that is bound to
 * this exact address (the route has checked that, without using the invite up). The invite link is what proves the address, so the
 * account is created already verified and NO verification mail is sent. If an unverified account for the address already exists
 * (someone typed it first), the invited person takes it over: the other password is replaced by this one, every session of it ends
 * and any live verification code or link is revoked, all in one transaction (the same protection the mail path gives by clearing
 * the password). A verified account is left alone ("exists": the person signs in and accepts the invite). Join links never come here.
 */
export async function registerInviteAccount(input: { email: string; firstName: string; surname: string; password: string; ip?: string | null; now?: Date }): Promise<InviteRegisterOutcome> {
  const now = input.now ?? new Date();
  const passwordHash = await hashAccountPassword(input.password);
  const existing = await unscopedPrisma.account.findUnique({ where: { email: input.email }, select: { id: true, emailVerifiedAt: true, disabledAt: true } });
  if (existing) {
    if (existing.emailVerifiedAt || existing.disabledAt) return "exists";
    const claimed = await unscopedPrisma.$transaction(async (tx) => {
      const updated = await tx.account.updateMany({
        where: { id: existing.id, emailVerifiedAt: null, disabledAt: null },
        data: { emailVerifiedAt: now, passwordHash, firstName: input.firstName, surname: input.surname, ...accountSessionVersionBump("password") }
      });
      if (updated.count !== 1) return false;
      await tx.accountToken.updateMany({ where: { accountId: existing.id, kind: "VERIFY_EMAIL", usedAt: null, revokedAt: null }, data: { revokedAt: now } });
      await tx.loginSession.updateMany({ where: { accountId: existing.id, revokedAt: null }, data: { revokedAt: now } });
      return true;
    });
    if (!claimed) return "exists";
    await recordAccountEvent(existing.id, "email_verified", { ip: input.ip, details: { via: "invite", passwordReplaced: true } });
    return "claimed_unverified";
  }
  const account = await unscopedPrisma.account.create({
    data: { email: input.email, firstName: input.firstName, surname: input.surname, passwordHash, emailVerifiedAt: now },
    select: { id: true }
  }).catch((error: unknown) => {
    if ((error as { code?: string })?.code !== "P2002") throw error;
    return null; // a parallel signup for the same address won the insert: leave it alone
  });
  if (!account) return "exists";
  await recordAccountEvent(account.id, "signup", { ip: input.ip });
  await recordAccountEvent(account.id, "email_verified", { ip: input.ip, details: { via: "invite" } });
  return "created_verified";
}
