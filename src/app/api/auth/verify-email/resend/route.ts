import { NextResponse } from "next/server";

import { getAccountSummary } from "@/lib/auth/accounts/accounts";
import { resendEmailVerification } from "@/lib/auth/accounts/email-verification";
import { accountMailIsConfigured } from "@/lib/auth/accounts/mailer";
import { MAIL_UNCONFIGURED_VERIFY_MESSAGE, readVerifier, RESEND_MESSAGE } from "@/lib/auth/verify-email-flow";
import { enterRequestCompanyContext, withCompanyRequest } from "@/lib/db/company-context";
import { loginClientIp, reserveSendAttempt, sendThrottleKeys } from "@/lib/db/login-throttle";

// Spec 3.1: a new code (60 s gap, 5 per hour per account in the library). Always the same 202, whether or not the
// address has an account, is verified, or hit a limit. The signup ticket carries over only from the browser that
// signed up.
async function handlePOST(request: Request) {
  enterRequestCompanyContext(); // fresh, unbound company context for this request (first, synchronous statement)
  const body = await request.json().catch(() => null);
  const verifier = await readVerifier(request, body?.email);
  if (verifier.accountId) {
    // Send throttle (s:, DROPPABLE-THROTTLE): shared with signup, 5 per address and 10 per IP per hour; same 202.
    const email = (await getAccountSummary(verifier.accountId))?.email ?? "";
    if (await reserveSendAttempt(sendThrottleKeys({ email, ip: loginClientIp(request) }))) {
      await resendEmailVerification(verifier.accountId, verifier.ticket);
    }
  }
  return NextResponse.json({ message: accountMailIsConfigured() ? RESEND_MESSAGE : MAIL_UNCONFIGURED_VERIFY_MESSAGE }, { status: 202 });
}

export const POST = withCompanyRequest(handlePOST);
