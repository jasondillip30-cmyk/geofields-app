import { NextResponse, type NextRequest } from "next/server";
import { isCostPermission } from "@/lib/cost-visibility";
import { canSeeCosts } from "@/lib/cost-visibility-server";

import { resolveActiveSession, resolveSignedIn } from "@/lib/auth/active-session";
import { isAccountEmailVerified } from "@/lib/auth/accounts/accounts";
import { canAccess, type Permission } from "@/lib/auth/permissions";
import { AuthConfigurationError } from "@/lib/auth/secret";
import { getSessionFromRequest } from "@/lib/auth/session";
import { EMAIL_VERIFICATION_REQUIRED, SESSION_COOKIE_NAME, TWO_FACTOR_ENROLLMENT_REQUIRED, VERIFY_EMAIL_PAGE } from "@/lib/auth/session-config";
import type { AccountOnlySession, AuthSession } from "@/lib/auth/session-types";
import { enterRequestCompanyContext } from "@/lib/db/company-context";
import { assertCompanyWritable } from "@/lib/plans/assert-company-writable";

export function twoFactorEnrollmentRequired() {
  return NextResponse.json(
    { message: "Set up your authenticator app to continue.", code: TWO_FACTOR_ENROLLMENT_REQUIRED, enrollPath: "/account/security" },
    { status: 403 }
  );
}

/** 403 for an account route that needs a verified email (spec 3.1: joining any company). */
export function emailVerificationRequired() {
  return NextResponse.json(
    { message: "Verify your email address first.", code: EMAIL_VERIFICATION_REQUIRED, verifyPath: VERIFY_EMAIL_PAGE },
    { status: 403 }
  );
}

export type SignedInAccount = {
  accountId: string;
  /** The company session (active or enrollment-only), or null for an `account` token. */
  company: AuthSession | null;
  /** The `account` token, or null for a company session. */
  account: AccountOnlySession | null;
  emailVerified: boolean;
};

/**
 * Account-level routes reachable with or without a company (spec 3.2: the picker, switching, email verification):
 * a DB-checked company session (also enrollment-only) or a DB-checked `account` token. Binds no company: these
 * routes never read tenant rows. `verifiedEmail: true` refuses an account whose email is not verified (403
 * EMAIL_VERIFICATION_REQUIRED); spec 3.1 needs that for joining any company.
 */
export async function requireSignedInAccount(request: NextRequest, options: { verifiedEmail?: boolean } = {}) {
  enterRequestCompanyContext(); // must stay the first, synchronous statement
  try {
    const result = await resolveSignedIn(request.cookies.get(SESSION_COOKIE_NAME)?.value);
    let signedIn: SignedInAccount | null = null;
    if (result.status === "account") {
      signedIn = { accountId: result.session.accountId, company: null, account: result.session, emailVerified: result.emailVerified };
    } else if (result.status === "active" || result.status === "needs_2fa_enrollment") {
      signedIn = { accountId: result.session.accountId, company: result.session, account: null, emailVerified: await isAccountEmailVerified(result.session.accountId) };
    }
    if (!signedIn) return { ok: false as const, response: NextResponse.json({ message: "Unauthorized" }, { status: 401 }) };
    if (options.verifiedEmail && !signedIn.emailVerified) return { ok: false as const, response: emailVerificationRequired() };
    return { ok: true as const, ...signedIn };
  } catch (error) {
    if (error instanceof AuthConfigurationError) {
      return { ok: false as const, response: NextResponse.json({ message: "Server auth configuration error: missing AUTH_SECRET." }, { status: 500 }) };
    }
    throw error;
  }
}

async function getSafeSession(request: NextRequest) {
  try {
    // Sentinel H2: never trust the token alone. The user must still exist and be
    // active, and permissions use the role stored in the database right now.
    const active = await resolveActiveSession(await getSessionFromRequest(request));
    if (active.status === "inactive") {
      return {
        ok: false as const,
        response: NextResponse.json({ message: "This account is not active." }, { status: 403 })
      };
    }
    if (active.status === "company_inactive") {
      return {
        ok: false as const,
        response: NextResponse.json({ message: "This company account is not active." }, { status: 403 })
      };
    }
    if (active.status === "needs_2fa_enrollment") {
      // Spec 3.1: an Admin or Manager password session without an authenticator may only enrol (/api/account/*).
      return { ok: false as const, response: twoFactorEnrollmentRequired() };
    }
    return { ok: true as const, session: active.status === "active" ? active.session : null };
  } catch (error) {
    if (error instanceof AuthConfigurationError) {
      return {
        ok: false as const,
        response: NextResponse.json(
          { message: "Server auth configuration error: missing AUTH_SECRET." },
          { status: 500 }
        )
      };
    }
    throw error;
  }
}

export async function requireApiPermission(request: NextRequest, permission: Permission) {
  // Multi-company: a fresh request context on the caller, bound to the session company once checked.
  // Must stay the first, synchronous statement (see enterRequestCompanyContext).
  enterRequestCompanyContext();
  const sessionResult = await getSafeSession(request);
  if (!sessionResult.ok) {
    return sessionResult;
  }

  const { session } = sessionResult;

  if (!session) {
    return {
      ok: false as const,
      response: NextResponse.json({ message: "Unauthorized" }, { status: 401 })
    };
  }

  if (!canAccess(session.role, permission)) {
    return {
      ok: false as const,
      response: NextResponse.json(
        { message: `Forbidden: missing required permission '${permission}'.` },
        { status: 403 }
      )
    };
  }

  // dec4 §1 cost toggle: money permissions are also denied while costs are hidden for this role in this company (fresh read; fails closed).
  if (isCostPermission(permission) && !(await canSeeCosts(session.role))) {
    return {
      ok: false as const,
      response: NextResponse.json({ message: "Forbidden: costs are hidden for your role." }, { status: 403 })
    };
  }

  const writable = await assertCompanyWritable(request, session.companyId);
  if (!writable.ok) return writable;
  return { ok: true as const, session };
}

/**
 * `moneyRoute: true` = the whole response is money (commercials, change orders, invoices, payments): denied while costs are hidden for the
 * caller's role. Without it the route stays reachable and must redact its own money with `auth.costsVisible` (redactCostFields).
 * A cost permission (finance:*) in the list only counts while costs are visible; the toggle never grants anything.
 */
export async function requireAnyApiPermission(
  request: NextRequest,
  permissions: Permission[],
  options: { moneyRoute?: boolean } = {}
) {
  // Multi-company: a fresh request context on the caller, bound to the session company once checked.
  // Must stay the first, synchronous statement (see enterRequestCompanyContext).
  enterRequestCompanyContext();
  const sessionResult = await getSafeSession(request);
  if (!sessionResult.ok) {
    return sessionResult;
  }

  const { session } = sessionResult;

  if (!session) {
    return {
      ok: false as const,
      response: NextResponse.json({ message: "Unauthorized" }, { status: 401 })
    };
  }

  const hasPermission = permissions.some((permission) => canAccess(session.role, permission));
  if (!hasPermission) {
    return {
      ok: false as const,
      response: NextResponse.json(
        { message: `Forbidden: missing one of required permissions [${permissions.join(", ")}].` },
        { status: 403 }
      )
    };
  }

  // dec4 §1 cost toggle (fresh read, fails closed). Same rule as requireApiPermission, which this guard used to skip.
  const costsVisible = await canSeeCosts(session.role);
  const allowedWithoutCosts = permissions.some((permission) => canAccess(session.role, permission) && !isCostPermission(permission));
  if (!costsVisible && (options.moneyRoute || !allowedWithoutCosts)) {
    return {
      ok: false as const,
      response: NextResponse.json({ message: "Forbidden: costs are hidden for your role." }, { status: 403 })
    };
  }

  const writable = await assertCompanyWritable(request, session.companyId);
  if (!writable.ok) return writable;
  return { ok: true as const, session, costsVisible };
}

/** Mutation on a money route (invoices, payments, change orders, commercials): the permission, then the cost toggle (hidden = 403). */
export async function requireApiPermissionWithCosts(request: NextRequest, permission: Permission) {
  const auth = await requireApiPermission(request, permission);
  if (!auth.ok) return auth;
  if (!(await canSeeCosts(auth.session.role))) {
    return { ok: false as const, response: NextResponse.json({ message: "Forbidden: costs are hidden for your role." }, { status: 403 }) };
  }
  return { ...auth, costsVisible: true as const };
}

/** Signed-in, existing, active user (role from the database); no permission check. */
export async function requireActiveApiSession(request: NextRequest) {
  // Multi-company: a fresh request context on the caller, bound to the session company once checked.
  // Must stay the first, synchronous statement (see enterRequestCompanyContext).
  enterRequestCompanyContext();
  const sessionResult = await getSafeSession(request);
  if (!sessionResult.ok) {
    return sessionResult;
  }
  if (!sessionResult.session) {
    return {
      ok: false as const,
      response: NextResponse.json({ message: "Unauthorized" }, { status: 401 })
    };
  }
  const session = sessionResult.session;
  const writable = await assertCompanyWritable(request, session.companyId);
  if (!writable.ok) return writable;
  return { ok: true as const, session };
}

/**
 * `/api/account/*` (spec 3.1/3.2): the signed-in person's own account, also reachable by an enrollment-only
 * session (so an Admin or Manager can set up the authenticator). Binds no company: these routes never read tenant
 * rows. `enrollmentOnly` tells the route which case it is.
 */
export async function requireAccountApiSession(request: NextRequest) {
  enterRequestCompanyContext(); // must stay the first, synchronous statement
  try {
    const active = await resolveActiveSession(await getSessionFromRequest(request));
    if (active.status === "active" || active.status === "needs_2fa_enrollment") {
      return { ok: true as const, session: active.session, enrollmentOnly: active.status === "needs_2fa_enrollment" };
    }
    if (active.status === "inactive") {
      return { ok: false as const, response: NextResponse.json({ message: "This account is not active." }, { status: 403 }) };
    }
    if (active.status === "company_inactive") {
      return { ok: false as const, response: NextResponse.json({ message: "This company account is not active." }, { status: 403 }) };
    }
    return { ok: false as const, response: NextResponse.json({ message: "Unauthorized" }, { status: 401 }) };
  } catch (error) {
    if (error instanceof AuthConfigurationError) {
      return {
        ok: false as const,
        response: NextResponse.json({ message: "Server auth configuration error: missing AUTH_SECRET." }, { status: 500 })
      };
    }
    throw error;
  }
}
