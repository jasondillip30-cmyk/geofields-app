// Accounts (spec multi-company.md 1, 3.1): one global personal account per email. Only this folder reads or
// writes Account* rows (arch:guard 'accounts').
import { unscopedPrisma } from "@/lib/db/unscoped";
import { recordAccountEvent } from "@/lib/auth/accounts/events";
import { getAccountMailer } from "@/lib/auth/accounts/mailer";
import { hashAccountPassword } from "@/lib/auth/accounts/passwords";
import { issueEmailVerification } from "@/lib/auth/accounts/email-verification";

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

/** Company-code login (until the email-only login of section 10 item 5 lands): the membership's account. */
export async function findAccountByIdForLogin(accountId: string) {
  return unscopedPrisma.account.findUnique({
    where: { id: accountId },
    select: { id: true, passwordHash: true, disabledAt: true, totpEnrolledAt: true }
  });
}

export async function getAccountSummary(accountId: string) {
  return unscopedPrisma.account.findUnique({
    where: { id: accountId },
    select: { id: true, email: true, firstName: true, surname: true, emailVerifiedAt: true, totpEnrolledAt: true, locale: true, phone: true, disabledAt: true }
  });
}

export type RegisterOutcome = "created" | "resent_unverified" | "notified_existing";

/**
 * Signup core (spec 3.1). The caller answers the same "Check your email" for every outcome. New email: create an
 * unverified account and send the code + link. Unverified existing: re-send a fresh code (password unchanged;
 * the verification step forces a new password when the signup ticket does not match). Verified existing:
 * nothing changes; the owner gets a "someone tried to sign up" note.
 */
export async function registerAccount(input: { email: string; firstName: string; surname: string; password: string; ticket: string; ip?: string | null }): Promise<RegisterOutcome> {
  const existing = await unscopedPrisma.account.findUnique({ where: { email: input.email }, select: { id: true, emailVerifiedAt: true } });
  if (existing?.emailVerifiedAt) {
    await getAccountMailer().send({ kind: "signup_existing", to: input.email });
    return "notified_existing";
  }
  if (existing) {
    await issueEmailVerification(existing.id, { ticket: input.ticket });
    return "resent_unverified";
  }
  const passwordHash = await hashAccountPassword(input.password);
  const account = await unscopedPrisma.account.create({
    data: { email: input.email, firstName: input.firstName, surname: input.surname, passwordHash },
    select: { id: true }
  });
  await recordAccountEvent(account.id, "signup", { ip: input.ip });
  await issueEmailVerification(account.id, { ticket: input.ticket });
  return "created";
}
