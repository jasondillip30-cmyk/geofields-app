import { SignJWT, jwtVerify, type JWTPayload } from "jose";
import type { NextRequest, NextResponse } from "next/server";

import { issueAccountLoginSession, issueLoginSession } from "@/lib/auth/accounts/login-sessions";
import {
  ACCOUNT_TOKEN_TYP,
  SESSION_COOKIE_NAME,
  SESSION_TOKEN_TYP,
  SESSION_TTL_SECONDS,
  TWO_FACTOR_CHALLENGE_TTL_SECONDS,
  TWO_FACTOR_CHALLENGE_TYP,
  VERIFY_STEP_TTL_SECONDS,
  VERIFY_STEP_TYP
} from "@/lib/auth/session-config";
import { purposeKey } from "@/lib/auth/purpose-keys";
import { resolveAuthSecretBytes } from "@/lib/auth/secret";
import { parseAccountClaims, parseSessionClaims } from "@/lib/auth/session-claims";
import type { AccountOnlySession, AuthSession, SessionAmr } from "@/lib/auth/session-types";

/** Signs already-issued claims. Exported for the Edge/claims tests; a token is only accepted with a live LoginSession. */
export async function signSessionClaims(session: AuthSession) {
  const claims = {
    typ: SESSION_TOKEN_TYP,
    jti: session.jti,
    accountId: session.accountId,
    membershipId: session.membershipId,
    userId: session.membershipId,
    companyId: session.companyId,
    sv: session.sv,
    msv: session.msv,
    amr: session.amr,
    email: session.email,
    name: session.name,
    role: session.role
  };
  return new SignJWT(claims as unknown as JWTPayload)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
    .sign(resolveAuthSecretBytes());
}

/**
 * Spec 3.2: signing a session creates its LoginSession row (`jti`) for the membership, with the account's and the
 * membership's current counters. Refuses (SessionIssueError) a membership that cannot sign in.
 */
export async function signSessionToken(input: { membershipId: string; amr: SessionAmr[]; accountId?: string }) {
  const issued = await issueLoginSession(input);
  const session: AuthSession = { typ: "session", userId: issued.membershipId, ...issued };
  return { token: await signSessionClaims(session), session };
}

/**
 * Spec 3.2: an `account` token (signed in, no company), backed by a LoginSession row without a membership. For the
 * company picker, "ask for an invite" and email verification; never accepted by a tenant route.
 */
export async function signAccountToken(input: { accountId: string; amr: SessionAmr[] }) {
  const issued = await issueAccountLoginSession(input);
  const session: AccountOnlySession = { typ: "account", ...issued };
  const token = await new SignJWT({ ...session } as unknown as JWTPayload)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${SESSION_TTL_SECONDS}s`)
    .sign(resolveAuthSecretBytes());
  return { token, session };
}

async function verifiedPayload(token: string) {
  try {
    const { payload } = await jwtVerify(token, resolveAuthSecretBytes(), { algorithms: ["HS256"], requiredClaims: ["exp"] });
    return payload as Record<string, unknown>;
  } catch {
    return null;
  }
}

/** A company session token, or null (bad signature, expired, wrong `typ` such as `account` or `2fa`). */
export async function verifySessionToken(token: string): Promise<AuthSession | null> {
  resolveAuthSecretBytes(); // a missing secret throws AuthConfigurationError here, not "invalid token"
  const payload = await verifiedPayload(token);
  return payload ? parseSessionClaims(payload) : null;
}

/** Either cookie kind: a company session or an `account` token (signature, expiry and claim shape only). */
export async function verifyAnySessionToken(token: string): Promise<AuthSession | AccountOnlySession | null> {
  resolveAuthSecretBytes(); // as above
  const payload = await verifiedPayload(token);
  if (!payload) return null;
  return payload.typ === ACCOUNT_TOKEN_TYP ? parseAccountClaims(payload) : parseSessionClaims(payload);
}

/**
 * Login step 2 challenge (spec 3.1): signed, `typ: "2fa"`, 5 minutes, never a cookie. It names the account only;
 * the company is chosen after the second factor (spec 3.1 step 3).
 */
export async function signTwoFactorChallenge(input: { accountId: string; challengeId: string }) {
  return new SignJWT({ typ: TWO_FACTOR_CHALLENGE_TYP, accountId: input.accountId, cid: input.challengeId })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${TWO_FACTOR_CHALLENGE_TTL_SECONDS}s`)
    .sign(purposeKey("2fa-challenge"));
}

export async function verifyTwoFactorChallenge(token: unknown): Promise<{ accountId: string; challengeId: string } | null> {
  if (typeof token !== "string" || !token) return null;
  try {
    const { payload } = await jwtVerify(token, purposeKey("2fa-challenge"), { algorithms: ["HS256"], requiredClaims: ["exp"] });
    if (payload.typ !== TWO_FACTOR_CHALLENGE_TYP) return null;
    const { accountId, cid } = payload as Record<string, unknown>;
    if (typeof accountId !== "string" || !accountId || typeof cid !== "string" || !cid) return null;
    return { accountId, challengeId: cid };
  } catch {
    return null;
  }
}

/** The set-password step after a verification that cleared the password: `typ: "verify"`, 10 minutes, httpOnly cookie. */
export async function signVerifyStepToken(input: { accountId: string; sv: number }) {
  return new SignJWT({ typ: VERIFY_STEP_TYP, accountId: input.accountId, sv: input.sv })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${VERIFY_STEP_TTL_SECONDS}s`)
    .sign(purposeKey("verify-step"));
}

export async function verifyVerifyStepToken(token: unknown): Promise<{ accountId: string; sv: number } | null> {
  if (typeof token !== "string" || !token) return null;
  try {
    const { payload } = await jwtVerify(token, purposeKey("verify-step"), { algorithms: ["HS256"], requiredClaims: ["exp"] });
    if (payload.typ !== VERIFY_STEP_TYP) return null;
    const { accountId, sv } = payload as Record<string, unknown>;
    if (typeof accountId !== "string" || !accountId || typeof sv !== "number" || !Number.isInteger(sv)) return null;
    return { accountId, sv };
  } catch {
    return null;
  }
}

export async function getSessionFromRequest(request: NextRequest) {
  const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
  if (!token) {
    return null;
  }
  return verifySessionToken(token);
}

export function setSessionCookie(response: NextResponse, token: string) {
  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: token,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_TTL_SECONDS
  });
}

export function clearSessionCookie(response: NextResponse) {
  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0
  });
}
