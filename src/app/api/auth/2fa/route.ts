import { NextResponse } from "next/server";

import { SessionIssueError } from "@/lib/auth/accounts/login-sessions";
import { verifySecondFactor } from "@/lib/auth/accounts/two-factor";
import { AuthConfigurationError } from "@/lib/auth/secret";
import { setSessionCookie, signSessionToken, verifyTwoFactorChallenge } from "@/lib/auth/session";
import { TWO_FACTOR_CHALLENGE_TTL_SECONDS } from "@/lib/auth/session-config";
import { enterRequestCompanyContext, withCompanyRequest } from "@/lib/db/company-context";
import { attemptClientIp, clearTwoFactorThrottle, consumeTwoFactorChallenge, reserveTwoFactorAttempt, TOO_MANY_ATTEMPTS_MESSAGE, twoFactorThrottleKeys } from "@/lib/db/auth-throttle";

const INVALID = "That code is not valid or has expired."; // one answer for a bad challenge, code or account

// Login step 2 (spec 3.1): the signed 5-minute challenge from /api/auth/login plus a 6-digit authenticator code or a
// recovery code. Success issues the session with amr [pwd, totp]. A used recovery code ends the person's other
// sessions (Account.sessionVersion bump) before this one is issued.
async function handlePOST(request: Request) {
  enterRequestCompanyContext(); // fresh, unbound company context for this request (first, synchronous statement)
  const body = await request.json().catch(() => null);
  try {
    const challenge = await verifyTwoFactorChallenge(body?.challenge);
    if (!challenge || typeof body?.code !== "string" || !body.code.trim()) {
      return NextResponse.json({ message: INVALID }, { status: 401 });
    }
    // Throttle (permanent, src/lib/db/auth-throttle.ts): t: / ti: per account (+ IP) and tc: 5 attempts per challenge, before the code check.
    const throttleKeys = twoFactorThrottleKeys({ accountId: challenge.accountId, ip: attemptClientIp(request), challengeId: challenge.challengeId });
    if (!(await reserveTwoFactorAttempt(throttleKeys))) return NextResponse.json({ message: TOO_MANY_ATTEMPTS_MESSAGE }, { status: 429 });
    const result = await verifySecondFactor(challenge.accountId, body.code);
    if (!result.ok) return NextResponse.json({ message: INVALID }, { status: 401 });
    await clearTwoFactorThrottle(throttleKeys);
    // Single use (Sentinel finding 6): a challenge that already signed someone in cannot mint another session.
    if (!(await consumeTwoFactorChallenge(challenge.challengeId, TWO_FACTOR_CHALLENGE_TTL_SECONDS * 1000))) {
      return NextResponse.json({ message: INVALID }, { status: 401 });
    }
    const { token, session } = await signSessionToken({ membershipId: challenge.membershipId, accountId: challenge.accountId, amr: ["pwd", "totp"] });
    const response = NextResponse.json({
      user: { id: session.userId, name: session.name, email: session.email, role: session.role },
      usedRecoveryCode: result.method === "recovery"
    });
    setSessionCookie(response, token);
    return response;
  } catch (error) {
    if (error instanceof SessionIssueError) return NextResponse.json({ message: INVALID }, { status: 401 });
    if (error instanceof AuthConfigurationError) {
      return NextResponse.json({ message: "Server auth configuration error: missing AUTH_SECRET." }, { status: 500 });
    }
    throw error;
  }
}

export const POST = withCompanyRequest(handlePOST);
