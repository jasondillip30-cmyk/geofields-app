import type { NextRequest } from "next/server";

import { requireAccountApiSession } from "@/lib/auth/api-guard";
import { accountJson, reissueSession } from "@/lib/auth/account-route";
import { regenerateRecoveryCodes, verifyCurrentTotp } from "@/lib/auth/accounts/two-factor";
import { withCompanyRequest } from "@/lib/db/company-context";
import { clearTwoFactorThrottle, LOGIN_THROTTLED_MESSAGE, loginClientIp, reserveTwoFactorAttempt, twoFactorThrottleKeys } from "@/lib/db/login-throttle";

// Spec 3.1: replace the recovery codes (old ones stop working). Needs a current authenticator code; bumps
// Account.sessionVersion (other sessions end) and re-issues this one.
async function handlePOST(request: NextRequest) {
  const auth = await requireAccountApiSession(request);
  if (!auth.ok) return auth.response;
  const body = await request.json().catch(() => null);
  // Throttle (droppable): t: / ti: of spec 3.1, checked and counted before the code check.
  const throttleKeys = twoFactorThrottleKeys({ accountId: auth.session.accountId, ip: loginClientIp(request) });
  if (!(await reserveTwoFactorAttempt(throttleKeys))) return accountJson({ message: LOGIN_THROTTLED_MESSAGE }, 429);
  if (!(await verifyCurrentTotp(auth.session.accountId, body?.code))) {
    return accountJson({ message: "That code is not valid or has expired." }, 400);
  }
  await clearTwoFactorThrottle(throttleKeys);
  const recoveryCodes = await regenerateRecoveryCodes(auth.session.accountId);
  if (!recoveryCodes) return accountJson({ message: "Set up an authenticator app first." }, 409);
  return reissueSession(accountJson({ recoveryCodes }), auth.session, auth.session.amr);
}

export const POST = withCompanyRequest(handlePOST);
