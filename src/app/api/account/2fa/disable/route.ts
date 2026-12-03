import type { NextRequest } from "next/server";

import { requireAccountApiSession } from "@/lib/auth/api-guard";
import { accountJson, reissueSession } from "@/lib/auth/account-route";
import { disableTotp, verifyCurrentTotp } from "@/lib/auth/accounts/two-factor";
import { withCompanyRequest } from "@/lib/db/company-context";
import { attemptClientIp, clearTwoFactorThrottle, reserveTwoFactorAttempt, TOO_MANY_ATTEMPTS_MESSAGE, twoFactorThrottleKeys } from "@/lib/db/auth-throttle";

// Spec 3.1: turn the authenticator off. Refused while any live membership is Admin or Manager. Needs a current
// authenticator code; bumps Account.sessionVersion (other sessions end) and re-issues this one.
async function handlePOST(request: NextRequest) {
  const auth = await requireAccountApiSession(request);
  if (!auth.ok) return auth.response;
  const body = await request.json().catch(() => null);
  // Throttle (permanent, src/lib/db/auth-throttle.ts): t: / ti: of spec 3.1, checked and counted before the code check.
  const throttleKeys = twoFactorThrottleKeys({ accountId: auth.session.accountId, ip: attemptClientIp(request) });
  if (!(await reserveTwoFactorAttempt(throttleKeys))) return accountJson({ message: TOO_MANY_ATTEMPTS_MESSAGE }, 429);
  if (!(await verifyCurrentTotp(auth.session.accountId, body?.code))) {
    return accountJson({ message: "That code is not valid or has expired." }, 400);
  }
  await clearTwoFactorThrottle(throttleKeys);
  const outcome = await disableTotp(auth.session.accountId);
  if (outcome === "required") return accountJson({ message: "Admins and Managers must keep an authenticator app." }, 409);
  if (outcome === "not_enrolled") return accountJson({ message: "No authenticator app is set up." }, 409);
  return reissueSession(accountJson({ ok: true }), auth.session, ["pwd"]);
}

export const POST = withCompanyRequest(handlePOST);
