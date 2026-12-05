// After the password (and the second factor, when enrolled): choose where the person lands (spec 3.1 step 3).
// Exactly one usable membership: a company session for it. Several: the last one used, if still usable; else the
// picker. None: "ask your Admin for an invite". There is no default company and nothing falls back to company #1.
// Picker, "none" and an unverified email get an `account` session (signed in, no company). Only ACTIVE companies
// are entered for now; the limited lock-state surface (spec 3.6) comes later.
import { NextResponse } from "next/server";

import { getAccountLanding, rememberLastMembership } from "@/lib/auth/accounts/accounts";
import { recordAccountEvent, type AccountEventType } from "@/lib/auth/accounts/events";
import { revokeLoginSession, SessionIssueError, type Amr } from "@/lib/auth/accounts/login-sessions";
import { chooseMembership, listAccountMemberships, needsTwoFactorEnrollment } from "@/lib/auth/accounts/memberships";
import { setSessionCookie, signAccountToken, signSessionToken } from "@/lib/auth/session";
import { CHOOSE_COMPANY_PAGE, TWO_FACTOR_ENROLLMENT_PAGE, VERIFY_EMAIL_PAGE } from "@/lib/auth/session-config";

/** Client IP for AccountEvent (keyed hash only; see crypto-util ipHash). Prefer x-real-ip (trusted proxy such as Vercel); leftmost x-forwarded-for is only safe when that proxy overwrites it. */
export function requestClientIp(request: Request): string | null {
  const real = request.headers.get("x-real-ip")?.trim();
  if (real) return real;
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || null;
}

/** The person's usable memberships in companies that can be entered now. */
export async function enterableMemberships(accountId: string) {
  return (await listAccountMemberships(accountId)).filter((m) => m.companyStatus === "ACTIVE");
}

/**
 * Issues the cookie for a signed-in account and answers the login / 2FA / verification call. `next` is where the
 * browser goes: null (the role's home or ?next=), the authenticator setup page, the picker, or email verification.
 * Throws SessionIssueError for a missing or disabled account.
 */
export async function completeSignIn(input: {
  accountId: string;
  amr: Amr[];
  ip?: string | null;
  /** Omitted when the caller already recorded its own event (email verification re-issuing the session). */
  event?: AccountEventType;
  extra?: Record<string, unknown>;
}): Promise<NextResponse> {
  const account = await getAccountLanding(input.accountId);
  if (!account || account.disabledAt) throw new SessionIssueError("Account cannot sign in.");
  const emailVerified = account.emailVerifiedAt !== null;
  const memberships = await enterableMemberships(account.id);
  const choice = chooseMembership(memberships, account.lastMembershipId);
  if (input.event) await recordAccountEvent(account.id, input.event, { ip: input.ip });

  if (choice.kind === "membership") {
    try {
      const { token, session } = await signSessionToken({ membershipId: choice.membershipId, accountId: account.id, amr: input.amr });
      await rememberLastMembership(account.id, session.membershipId);
      const needs2faEnrollment = needsTwoFactorEnrollment({ role: session.role, amr: session.amr, totpEnrolledAt: account.totpEnrolledAt });
      const response = NextResponse.json({
        ...input.extra,
        user: { id: session.userId, name: session.name, email: session.email, role: session.role },
        needs2faEnrollment,
        emailVerified,
        next: needs2faEnrollment ? TWO_FACTOR_ENROLLMENT_PAGE : null
      });
      setSessionCookie(response, token);
      return response;
    } catch (error) {
      if (!(error instanceof SessionIssueError)) throw error; // membership changed meanwhile: the picker decides
    }
  }

  const { token } = await signAccountToken({ accountId: account.id, amr: input.amr });
  const response = NextResponse.json({
    ...input.extra,
    user: null,
    needs2faEnrollment: false,
    emailVerified,
    next: !emailVerified && choice.kind === "none" ? VERIFY_EMAIL_PAGE : CHOOSE_COMPANY_PAGE
  });
  setSessionCookie(response, token);
  return response;
}

/**
 * POST /api/account/switch (spec 3.2): into another membership of the same account, from a company or an `account`
 * session. The target must be the caller's own, ACTIVE and isActive, in an ACTIVE company; otherwise one 404. The
 * new LoginSession is issued first, then the current one is revoked (the old token dies at once), the account
 * remembers the choice and AccountEvent records it. The 2FA rule is evaluated for the target role on the next
 * request (enrollment-only or a new sign-in), with the authentication methods of the current session.
 */
export async function switchCompany(input: { accountId: string; currentJti: string; amr: Amr[]; membershipId: unknown; ip?: string | null; landing?: string; status?: number }) {
  const target = typeof input.membershipId === "string"
    ? (await enterableMemberships(input.accountId)).find((m) => m.id === input.membershipId && m.status === "ACTIVE" && m.isActive)
    : undefined;
  if (!target) return NextResponse.json({ message: "That company is not available." }, { status: 404 });
  const account = await getAccountLanding(input.accountId);
  if (!account || account.disabledAt) return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  let issued;
  try {
    issued = await signSessionToken({ membershipId: target.id, accountId: input.accountId, amr: input.amr });
  } catch (error) {
    if (error instanceof SessionIssueError) return NextResponse.json({ message: "That company is not available." }, { status: 404 });
    throw error;
  }
  await revokeLoginSession(input.currentJti);
  await rememberLastMembership(input.accountId, target.id);
  await recordAccountEvent(input.accountId, "switch", { ip: input.ip, details: { membershipId: target.id } });
  const { token, session } = issued;
  const needs2faEnrollment = needsTwoFactorEnrollment({ role: session.role, amr: session.amr, totpEnrolledAt: account.totpEnrolledAt });
  const response = NextResponse.json({
    user: { id: session.userId, name: session.name, email: session.email, role: session.role },
    needs2faEnrollment,
    // `landing` (create-company: the setup wizard) is where the person goes, after the authenticator setup if needed.
    next: needs2faEnrollment ? (input.landing ? `${TWO_FACTOR_ENROLLMENT_PAGE}?next=${input.landing}` : TWO_FACTOR_ENROLLMENT_PAGE) : (input.landing ?? null)
  }, { status: input.status ?? 200 });
  setSessionCookie(response, token);
  return response;
}
