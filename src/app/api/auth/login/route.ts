import { randomUUID } from "node:crypto";

import { NextResponse } from "next/server";

import { findAccountForLogin, normaliseAccountEmail } from "@/lib/auth/accounts/accounts";
import { SessionIssueError } from "@/lib/auth/accounts/login-sessions";
import { verifyAccountPassword } from "@/lib/auth/accounts/passwords";
import { AuthConfigurationError } from "@/lib/auth/secret";
import { signTwoFactorChallenge } from "@/lib/auth/session";
import { completeSignIn, requestClientIp } from "@/lib/auth/sign-in";
import { enterRequestCompanyContext, withCompanyRequest } from "@/lib/db/company-context";
import { clearLoginThrottle, LOGIN_THROTTLED_MESSAGE, loginClientIp, loginThrottleKeys, reserveLoginAttempt } from "@/lib/db/login-throttle";

const INVALID = "Invalid email or password."; // spec 3.1: one message for every failure

// Spec 3.1 login: email + password on the personal Account; no company code. Unknown email, disabled account,
// Google-only (no password) or a wrong password: the same 401 after the same bcrypt work (fixed dummy hash). With an
// authenticator: a 5-minute challenge and no cookie (POST /api/auth/2fa). Otherwise the company is chosen
// (src/lib/auth/sign-in.ts): one usable membership, the last one used, or the picker.
async function handlePOST(request: Request) {
  enterRequestCompanyContext(); // fresh, unbound company context for this request (first, synchronous statement)
  const body = await request.json().catch(() => null);
  const rawEmail = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";

  if (!rawEmail || !password) {
    return NextResponse.json({ message: "Email and password are required." }, { status: 400 });
  }

  // Throttle (M3, DROPPABLE-THROTTLE): email + IP (5), email across IPs (20), IP alone (50), reserved before any
  // password work; a refused attempt still pays the dummy compare so a lock looks the same for any email.
  const throttleKeys = loginThrottleKeys({ email: rawEmail, ip: loginClientIp(request) });
  if (!(await reserveLoginAttempt(throttleKeys))) {
    await verifyAccountPassword(password, null);
    return NextResponse.json({ message: LOGIN_THROTTLED_MESSAGE }, { status: 429 });
  }

  const email = normaliseAccountEmail(rawEmail);
  const account = email ? await findAccountForLogin(email) : null;
  const passwordMatches = await verifyAccountPassword(password, account && !account.disabledAt ? account.passwordHash : null);
  if (!account || account.disabledAt || !passwordMatches) {
    return NextResponse.json({ message: INVALID }, { status: 401 });
  }
  await clearLoginThrottle(throttleKeys); // the password was right (with or without a second step to come)

  try {
    if (account.totpEnrolledAt) {
      // Spec 3.1 step 2: no cookie yet; POST /api/auth/2fa with this challenge and a TOTP or recovery code.
      const challenge = await signTwoFactorChallenge({ accountId: account.id, challengeId: randomUUID() });
      return NextResponse.json({ step: "2fa", challenge });
    }
    return await completeSignIn({ accountId: account.id, amr: ["pwd"], ip: requestClientIp(request), event: "login" });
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
