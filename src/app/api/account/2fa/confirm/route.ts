import type { NextRequest } from "next/server";

import { requireAccountApiSession } from "@/lib/auth/api-guard";
import { accountJson, reissueSession } from "@/lib/auth/account-route";
import { confirmTotpEnrollment } from "@/lib/auth/accounts/two-factor";
import { withCompanyRequest } from "@/lib/db/company-context";
import { attemptClientIp, clearTwoFactorThrottle, reserveTwoFactorAttempt, TOO_MANY_ATTEMPTS_MESSAGE, twoFactorThrottleKeys } from "@/lib/db/auth-throttle";

// Spec 3.1: finish setup with the ticket from /enroll and the first code. Stores the encrypted secret, creates 10
// recovery codes (returned once), bumps Account.sessionVersion (every session of the person ends, so a stolen
// pre-2FA cookie dies) and gives this browser a fresh session that has passed the authenticator.
async function handlePOST(request: NextRequest) {
  const auth = await requireAccountApiSession(request);
  if (!auth.ok) return auth.response;
  const body = await request.json().catch(() => null);
  const ticket = typeof body?.ticket === "string" ? body.ticket : "";
  const code = typeof body?.code === "string" ? body.code.trim() : "";
  if (!ticket || !/^\d{6}$/.test(code)) return accountJson({ message: "That code is not valid or has expired." }, 400);
  // Throttle (permanent, src/lib/db/auth-throttle.ts): t: / ti: of spec 3.1, checked and counted before the code check.
  const throttleKeys = twoFactorThrottleKeys({ accountId: auth.session.accountId, ip: attemptClientIp(request) });
  if (!(await reserveTwoFactorAttempt(throttleKeys))) return accountJson({ message: TOO_MANY_ATTEMPTS_MESSAGE }, 429);
  const recoveryCodes = await confirmTotpEnrollment(auth.session.accountId, auth.session.jti, ticket, code);
  if (!recoveryCodes) return accountJson({ message: "That code is not valid or has expired." }, 400);
  await clearTwoFactorThrottle(throttleKeys);
  const amr = auth.session.amr.includes("google") ? auth.session.amr : (["pwd", "totp"] as const);
  return reissueSession(accountJson({ recoveryCodes }), auth.session, [...new Set([...amr, "totp" as const])]);
}

export const POST = withCompanyRequest(handlePOST);
