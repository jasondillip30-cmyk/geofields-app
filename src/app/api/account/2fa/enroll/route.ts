import type { NextRequest } from "next/server";

import { requireAccountApiSession } from "@/lib/auth/api-guard";
import { accountJson } from "@/lib/auth/account-route";
import { beginTotpEnrollment, EmailVerificationRequiredError } from "@/lib/auth/accounts/two-factor";
import { EMAIL_VERIFICATION_REQUIRED, VERIFY_EMAIL_PAGE } from "@/lib/auth/session-config";
import { withCompanyRequest } from "@/lib/db/company-context";

// Spec 3.1: start authenticator setup. Nothing is stored yet: the secret travels (encrypted) in a 10-minute signed
// ticket that /confirm needs with the first code, from this same session. The secret goes only to this browser
// (shown once, never logged). The email must be verified first (Sentinel must-fix 3): 403 EMAIL_VERIFICATION_REQUIRED.
async function handlePOST(request: NextRequest) {
  const auth = await requireAccountApiSession(request);
  if (!auth.ok) return auth.response;
  let started;
  try {
    started = await beginTotpEnrollment(auth.session.accountId, auth.session.jti);
  } catch (error) {
    if (!(error instanceof EmailVerificationRequiredError)) throw error;
    return accountJson({ code: EMAIL_VERIFICATION_REQUIRED, message: "Verify your email address first. We send a 6-digit code to it.", next: VERIFY_EMAIL_PAGE }, 403);
  }
  if (started.alreadyEnrolled) return accountJson({ message: "An authenticator app is already set up." }, 409);
  return accountJson({ ticket: started.ticket, secret: started.secret, otpauthUri: started.otpauthUri });
}

export const POST = withCompanyRequest(handlePOST);
