// Memberships of an account across companies (spec 3.1 step 3, 3.2, 3.3). A membership is a `User` row. This
// file reads across companies on purpose (an account's own memberships only), so it uses the unscoped client.
import type { CompanyStatus, UserRole } from "@prisma/client";

import type { Amr } from "@/lib/auth/accounts/login-sessions";
import { unscopedPrisma } from "@/lib/db/unscoped";

/** Company states in which a membership can be chosen (full or the limited locked surface; spec 3.6). */
const ENTERABLE: ReadonlySet<CompanyStatus> = new Set(["ACTIVE", "PENDING_PAYMENT", "LOCKED_UNPAID"]);

export type AccountMembership = {
  id: string;
  companyId: string;
  companyName: string;
  companyStatus: CompanyStatus;
  role: UserRole;
  displayName: string;
  status: "PENDING" | "ACTIVE" | "REMOVED";
  isActive: boolean;
};

export async function listAccountMemberships(accountId: string): Promise<AccountMembership[]> {
  const rows = await unscopedPrisma.user.findMany({
    where: { accountId, status: { not: "REMOVED" } },
    select: { id: true, companyId: true, role: true, fullName: true, status: true, isActive: true, company: { select: { name: true, status: true } } },
    orderBy: { createdAt: "asc" }
  });
  return rows.map((r) => ({ id: r.id, companyId: r.companyId, companyName: r.company.name, companyStatus: r.company.status, role: r.role, displayName: r.fullName, status: r.status, isActive: r.isActive }));
}

export const isUsableMembership = (m: Pick<AccountMembership, "status" | "isActive" | "companyStatus">) =>
  m.status === "ACTIVE" && m.isActive && ENTERABLE.has(m.companyStatus);

/**
 * Spec 3.1 step 3: exactly one usable membership -> it; else the last one used if still usable; else the picker.
 * No default company, no fallback to company #1. `none` = "ask your Admin for an invite".
 */
export function chooseMembership(memberships: AccountMembership[], lastMembershipId: string | null | undefined):
  { kind: "membership"; membershipId: string } | { kind: "picker" } | { kind: "none" } {
  const usable = memberships.filter(isUsableMembership);
  if (usable.length === 0) return { kind: "none" };
  if (usable.length === 1) return { kind: "membership", membershipId: usable[0].id };
  const last = usable.find((m) => m.id === lastMembershipId);
  return last ? { kind: "membership", membershipId: last.id } : { kind: "picker" };
}

export const roleRequiresTotp = (role: UserRole) => role === "ADMIN" || role === "MANAGER";

/**
 * Jason, Dec 2, 2026 10:58 PM: an ADMIN or MANAGER membership needs an enrolled authenticator, including Google
 * sessions. REQUIRE_TOTP_FOR_GOOGLE_ADMINS defaults ON; only the exact value "false" turns the Google case off.
 * Checked on every request against the active company's membership role.
 */
export function requireTotpForGoogleAdmins() {
  return process.env.REQUIRE_TOTP_FOR_GOOGLE_ADMINS !== "false";
}

/**
 * The 2FA rule per request (spec 3.1/3.2; Sentinel must-fix 2): an ADMIN or MANAGER session must have PASSED the
 * second factor (`amr` includes `totp`), not merely belong to an enrolled account. Google sessions too, unless
 * REQUIRE_TOTP_FOR_GOOGLE_ADMINS is exactly "false".
 * - "ok": full access;
 * - "enroll": no authenticator yet: enrollment-only session;
 * - "verify": enrolled, but this session never entered a code (e.g. Google-only, or issued before enrolment
 *   elsewhere): not accepted; the person signs in again and passes the code step.
 */
export type SecondFactorState = "ok" | "enroll" | "verify";

export function secondFactorState(input: { role: UserRole; amr: readonly string[]; totpEnrolledAt: Date | null }): SecondFactorState {
  if (!roleRequiresTotp(input.role)) return "ok";
  const googleExempt = input.amr.includes("google" satisfies Amr) && !requireTotpForGoogleAdmins();
  if (googleExempt) return "ok";
  if (!input.totpEnrolledAt) return "enroll";
  return input.amr.includes("totp" satisfies Amr) ? "ok" : "verify";
}

export function needsTwoFactorEnrollment(input: { role: UserRole; amr: readonly string[]; totpEnrolledAt: Date | null }) {
  return secondFactorState(input) === "enroll";
}

/** Disabling 2FA is refused while any live membership of the account needs it. */
export async function accountHasTotpRequiredMembership(accountId: string) {
  return (await unscopedPrisma.user.count({ where: { accountId, status: "ACTIVE", isActive: true, role: { in: ["ADMIN", "MANAGER"] } } })) > 0;
}

/**
 * Sign-in emails of the given accounts (spec section 10 item 6: the employees list reads the email through the
 * account relation). Only ids the caller already read from its own company's memberships are passed in.
 */
export async function accountEmails(accountIds: string[]): Promise<Map<string, string>> {
  const ids = [...new Set(accountIds)];
  if (ids.length === 0) return new Map();
  const rows = await unscopedPrisma.account.findMany({ where: { id: { in: ids } }, select: { id: true, email: true } });
  return new Map(rows.map((r) => [r.id, r.email]));
}

/** Does the account hold a non-removed membership in a company other than `companyId`? (A plain read; used to refuse company-wide actions on a shared account.) */
export async function accountBelongsElsewhere(accountId: string, companyId: string): Promise<boolean> {
  return (await unscopedPrisma.user.count({ where: { accountId, companyId: { not: companyId }, status: { not: "REMOVED" } } })) > 0;
}

/** Which of the given accounts have a verified email (Sentinel S5: the Employees list offers "Verify email" for the others). */
export async function accountsEmailVerified(accountIds: string[]): Promise<Map<string, boolean>> {
  const ids = [...new Set(accountIds)];
  if (ids.length === 0) return new Map();
  const rows = await unscopedPrisma.account.findMany({ where: { id: { in: ids } }, select: { id: true, emailVerifiedAt: true } });
  return new Map(rows.map((r) => [r.id, r.emailVerifiedAt !== null]));
}

/**
 * Bore (block 4): the ACTIVE membership in `companyId` whose sign-in email (through its account, or the legacy row
 * email when it has no account) is `email`, so an invite to someone already in the company is refused up front.
 * Only the inviter's own company is read, and its Employees list already shows these people.
 */
export async function activeMemberWithEmail(companyId: string, email: string) {
  return unscopedPrisma.user.findFirst({
    where: { companyId, status: "ACTIVE", OR: [{ account: { email } }, { accountId: null, email }] },
    select: { id: true, fullName: true, role: true }
  });
}
