import { NextResponse } from "next/server";

import { runAfterResponse } from "@/lib/after-response";
import { getAccountSummary } from "@/lib/auth/accounts/accounts";
import { resendEmailVerification } from "@/lib/auth/accounts/email-verification";
import { accountMailIsConfigured } from "@/lib/auth/accounts/mailer";
import { MAIL_UNCONFIGURED_VERIFY_MESSAGE, readVerifier, RESEND_MESSAGE } from "@/lib/auth/verify-email-flow";
import { enterRequestCompanyContext, withCompanyRequest } from "@/lib/db/company-context";
import { loginClientIp, reserveSendAttempt, sendThrottleKeys } from "@/lib/db/login-throttle";

// Spec 3.1: a new code (60 s gap, 5 per hour per account in the library). Always the same 202, whether or not the
// address has an account, is verified, or hit a limit. The signup ticket carries over only from the browser that
// signed up.
// Frankie should-fix: the account lookup, send throttle and token issue all run after the response (runAfterResponse),
// the way password reset already does, so a known unverified address writes no token before the 202 and a slow issue
// cannot show which addresses exist.
async function handlePOST(request: Request) {
  enterRequestCompanyContext(); // fresh, unbound company context for this request (first, synchronous statement)
  const body = await request.json().catch(() => null);
  const email = body?.email;
  const cookie = request.headers.get("cookie") ?? "";
  const ip = loginClientIp(request);
  runAfterResponse("verify-email resend", async () => {
    const verifier = await readVerifier(new Request("http://localhost/api/auth/verify-email/resend", { headers: { cookie } }), email);
    if (!verifier.accountId) return;
    const address = (await getAccountSummary(verifier.accountId))?.email ?? "";
    if (await reserveSendAttempt(sendThrottleKeys({ email: address, ip }))) {
      await resendEmailVerification(verifier.accountId, verifier.ticket);
    }
  });
  return NextResponse.json({ message: accountMailIsConfigured() ? RESEND_MESSAGE : MAIL_UNCONFIGURED_VERIFY_MESSAGE }, { status: 202 });
}

export const POST = withCompanyRequest(handlePOST);
