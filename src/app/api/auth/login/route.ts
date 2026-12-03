import { randomUUID } from "node:crypto";

import { NextResponse } from "next/server";

import { findAccountByIdForLogin } from "@/lib/auth/accounts/accounts";
import { SessionIssueError } from "@/lib/auth/accounts/login-sessions";
import { needsTwoFactorEnrollment } from "@/lib/auth/accounts/memberships";
import { verifyAccountPassword } from "@/lib/auth/accounts/passwords";
import { AuthConfigurationError } from "@/lib/auth/secret";
import { setSessionCookie, signSessionToken, signTwoFactorChallenge } from "@/lib/auth/session";
import { normalizeCompanyCode } from "@/lib/company-code";
import { bindRequestCompany, enterRequestCompanyContext, withCompanyRequest } from "@/lib/db/company-context";
import {
  clearLoginThrottle,
  LOGIN_THROTTLED_MESSAGE,
  loginClientIp,
  loginThrottleKeys,
  reserveLoginAttempt,
  throttleCompanyCode
} from "@/lib/db/login-throttle";
import { unscopedPrisma } from "@/lib/db/unscoped";
import { prisma } from "@/lib/prisma";

const INVALID = "Invalid company code, email or password."; // spec 3.1: one message for every failure

// Company code + email + password picks the membership; the password and 2FA belong to its personal Account
// (spec 3.1). The email-only login with the company picker replaces the code later (section 10 item 5, switching).
async function handlePOST(request: Request) {
  enterRequestCompanyContext(); // fresh, unbound company context for this request (first, synchronous statement)
  const body = await request.json().catch(() => null);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";

  if (!email || !password) {
    return NextResponse.json({ message: "Email and password are required." }, { status: 400 });
  }

  // Throttle (M3, droppable): code + email + IP (5), code + email across IPs (20) and IP alone (50), checked before any
  // lookup. A locked key gets the same answer and the same bcrypt work whether or not the company or user exists.
  const throttleKeys = loginThrottleKeys({ companyCode: throttleCompanyCode(body?.companyCode), email, ip: loginClientIp(request) });
  // Checked and counted in one locked step before the password compare, so a parallel burst cannot overshoot
  // (Scout P2 F6). Every attempt counts; a correct one gives its slot back below.
  if (!(await reserveLoginAttempt(throttleKeys))) {
    await verifyAccountPassword(password, null);
    return NextResponse.json({ message: LOGIN_THROTTLED_MESSAGE }, { status: 429 });
  }

  // Company first. The code is required: a missing, empty, whitespace-only, malformed or non-string code fails like
  // an unknown one (same 401, same bcrypt work through verifyAccountPassword's fixed dummy hash).
  const companyCode = typeof body?.companyCode === "string" ? normalizeCompanyCode(body.companyCode) : null;
  const company = companyCode
    ? await unscopedPrisma.company.findUnique({ where: { code: companyCode }, select: { id: true, status: true } }) // unscoped: no company yet
    : null;
  if (company?.status === "ACTIVE") bindRequestCompany(company.id);
  // Lock / suspension states get their own handling in phase 3; until then only ACTIVE companies sign in.
  const membership = company && company.status === "ACTIVE"
    ? await prisma.user.findUnique({
        where: { companyId_email: { companyId: company.id, email } }, // scoped to that company
        select: { id: true, accountId: true, isActive: true, status: true }
      })
    : null;
  const usable = membership && membership.isActive && membership.status === "ACTIVE" && membership.accountId ? membership : null;
  const account = usable?.accountId ? await findAccountByIdForLogin(usable.accountId) : null;

  // Unknown company or email, inactive or removed membership, no account, disabled account, Google-only (no
  // password) or a wrong password: the same 401 after the same bcrypt work.
  const passwordMatches = await verifyAccountPassword(password, account && !account.disabledAt ? account.passwordHash : null);
  if (!usable || !account || account.disabledAt || !passwordMatches) {
    return NextResponse.json({ message: INVALID }, { status: 401 });
  }
  await clearLoginThrottle(throttleKeys);

  try {
    if (account.totpEnrolledAt) {
      // Spec 3.1 step 2: no cookie yet; POST /api/auth/2fa with this challenge and a TOTP or recovery code.
      const challenge = await signTwoFactorChallenge({ accountId: account.id, membershipId: usable.id, challengeId: randomUUID() });
      return NextResponse.json({ step: "2fa", challenge });
    }
    const { token, session } = await signSessionToken({ membershipId: usable.id, amr: ["pwd"] });
    const response = NextResponse.json({
      user: { id: session.userId, name: session.name, email: session.email, role: session.role },
      needs2faEnrollment: needsTwoFactorEnrollment({ role: session.role, amr: session.amr, totpEnrolledAt: null })
    });
    setSessionCookie(response, token);
    return response;
  } catch (error) {
    if (error instanceof SessionIssueError) return NextResponse.json({ message: INVALID }, { status: 401 }); // changed meanwhile
    if (error instanceof AuthConfigurationError) {
      return NextResponse.json(
        { message: "Server auth configuration error: missing AUTH_SECRET." },
        { status: 500 }
      );
    }
    throw error;
  }
}

export const POST = withCompanyRequest(handlePOST);
