import type { NextRequest } from "next/server";

import { loadLoginSessionForCheck } from "@/lib/auth/accounts/login-sessions";
import { secondFactorState } from "@/lib/auth/accounts/memberships";
import { SESSION_COOKIE_NAME } from "@/lib/auth/session-config";
import { verifyAnySessionToken, verifySessionToken } from "@/lib/auth/session";
import type { AccountOnlySession, AuthSession } from "@/lib/auth/session-types";
import { bindRequestCompany, enterRequestCompanyContext } from "@/lib/db/company-context";

export type ActiveSessionResult =
  | { status: "active"; session: AuthSession }
  /** Admin/Manager password session without an authenticator: only /api/account/*, /account/security, logout. */
  | { status: "needs_2fa_enrollment"; session: AuthSession }
  | { status: "missing" }
  /** Admin/Manager of an enrolled account whose session never passed the code (Sentinel must-fix 2): 401, sign in again. */
  | { status: "needs_2fa" }
  | { status: "removed" }
  | { status: "inactive" }
  | { status: "company_inactive" };

/**
 * Re-checks a verified session token against the database on every request (spec multi-company 3.2). One read of
 * the LoginSession row (`jti`) joined to its account, membership and company. Trusted only while:
 * - the row exists, is not revoked and not expired, and is the token's account and membership;
 * - the account exists, is not disabled, and its sessionVersion equals `sv`;
 * - the membership belongs to that account and to the token's company (a token never hops companies), is ACTIVE
 *   and isActive (inactive keeps its own 403; REMOVED or PENDING is "removed"), and its sessionVersion equals `msv`;
 * - the company is ACTIVE (lock-state pages come later).
 * Role, name and email always come from the database. Then the 2FA rule (spec 3.1, secondFactorState): an Admin or Manager
 * without an authenticator gets an enrollment-only result; one whose session never passed the code gets needs_2fa. The company context is bound only for an active session,
 * so the scoped client stays closed to an enrollment-only one. Memoised nowhere: every request re-reads.
 */
export async function resolveActiveSession(session: AuthSession | null): Promise<ActiveSessionResult> {
  if (!session) return { status: "missing" };
  const row = await loadLoginSessionForCheck(session.jti);
  if (!row || row.revokedAt || row.expiresAt.getTime() <= Date.now()) return { status: "missing" };
  if (row.accountId !== session.accountId || row.membershipId !== session.membershipId) return { status: "missing" };
  const { account, membership } = row;
  if (!account || account.disabledAt || account.sessionVersion !== session.sv) return { status: "missing" };
  if (!membership || membership.accountId !== account.id || membership.companyId !== session.companyId) return { status: "missing" };
  if (!membership.isActive) return { status: "inactive" }; // before the version check: keeps the deactivated-user 403s
  if (membership.status !== "ACTIVE") return { status: "removed" };
  if (membership.sessionVersion !== session.msv) return { status: "missing" };
  if (membership.company.status !== "ACTIVE") return { status: "company_inactive" };
  const checked: AuthSession = {
    typ: "session",
    jti: row.id,
    accountId: account.id,
    membershipId: membership.id,
    userId: membership.id,
    companyId: membership.companyId,
    sv: account.sessionVersion,
    msv: membership.sessionVersion,
    amr: row.amr as AuthSession["amr"],
    email: account.email,
    name: membership.fullName,
    role: membership.role
  };
  const secondFactor = secondFactorState({ role: membership.role, amr: checked.amr, totpEnrolledAt: account.totpEnrolledAt });
  if (secondFactor === "verify") return { status: "needs_2fa" };
  if (secondFactor === "enroll") return { status: "needs_2fa_enrollment", session: checked };
  bindRequestCompany(membership.companyId);
  return { status: "active", session: checked };
}

export async function verifyActiveSessionToken(token: string | null | undefined): Promise<AuthSession | null> {
  enterRequestCompanyContext(); // must stay the first, synchronous statement
  if (!token) return null;
  const result = await resolveActiveSession(await verifySessionToken(token));
  return result.status === "active" ? result.session : null;
}

/** For the root layout and /api/auth/session: the full result, so an enrollment-only session can be routed. */
export async function resolveActiveSessionToken(token: string | null | undefined): Promise<ActiveSessionResult> {
  enterRequestCompanyContext(); // must stay the first, synchronous statement
  if (!token) return { status: "missing" };
  return resolveActiveSession(await verifySessionToken(token));
}

export async function getActiveSessionFromRequest(request: NextRequest): Promise<AuthSession | null> {
  enterRequestCompanyContext(); // must stay the first, synchronous statement
  return verifyActiveSessionToken(request.cookies.get(SESSION_COOKIE_NAME)?.value);
}

export type AccountSessionResult =
  | { status: "account"; session: AccountOnlySession; emailVerified: boolean }
  | { status: "missing" };

/**
 * The per-request check of an `account` token (spec 3.2): the LoginSession row exists, is live, belongs to the
 * account and has no membership; the account exists, is not disabled, and `sv` matches. Binds no company: an
 * account session never reads tenant rows. Email verification comes from the database, not the `ev` hint.
 */
export async function resolveAccountSession(session: AccountOnlySession | null): Promise<AccountSessionResult> {
  if (!session) return { status: "missing" };
  const row = await loadLoginSessionForCheck(session.jti);
  if (!row || row.revokedAt || row.expiresAt.getTime() <= Date.now()) return { status: "missing" };
  if (row.accountId !== session.accountId || row.membershipId !== null) return { status: "missing" };
  const { account } = row;
  if (!account || account.disabledAt || account.sessionVersion !== session.sv) return { status: "missing" };
  const emailVerified = account.emailVerifiedAt !== null;
  return {
    status: "account",
    emailVerified,
    session: {
      typ: "account", jti: row.id, accountId: account.id, sv: account.sessionVersion, amr: row.amr as AccountOnlySession["amr"],
      email: account.email, name: `${account.firstName} ${account.surname}`.trim(), ev: emailVerified
    }
  };
}

export type SignedInResult = ActiveSessionResult | AccountSessionResult;

/** Either cookie kind, checked against the database: a company session result, or an account session result. */
export async function resolveSignedIn(token: string | null | undefined): Promise<SignedInResult> {
  if (!token) return { status: "missing" };
  const claims = await verifyAnySessionToken(token);
  if (!claims) return { status: "missing" };
  return claims.typ === "account" ? resolveAccountSession(claims) : resolveActiveSession(claims);
}
