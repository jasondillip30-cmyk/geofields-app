import { NextResponse } from "next/server";

import { runAfterResponse } from "@/lib/after-response";
import { getAccountSummary, normaliseAccountEmail } from "@/lib/auth/accounts/accounts";
import { resendEmailVerification } from "@/lib/auth/accounts/email-verification";
import { accountMailIsConfigured } from "@/lib/auth/accounts/mailer";
import { SESSION_COOKIE_NAME } from "@/lib/auth/session-config";
import { MAIL_UNCONFIGURED_VERIFY_MESSAGE, readVerifier, requestCookie, RESEND_MESSAGE } from "@/lib/auth/verify-email-flow";
import { enterRequestCompanyContext, withCompanyRequest } from "@/lib/db/company-context";
import { loginClientIp, reserveSendAttempt, sendThrottleKeys } from "@/lib/db/login-throttle";

// Spec 3.1: a new code (60 s gap, 5 per hour per account in the library). Always the same 202, whether or not the
// address has an account, is verified, or hit a limit. The signup ticket carries over only from the browser that
// signed up.
// The account lookup and token issue run after the response (runAfterResponse), so a known unverified address
// writes no token before the 202. The send-throttle slot is reserved first on the typed email (normalised the same
// way sendThrottleKeys already does) plus IP, for every address including unknown ones, matching password reset:
// only an under-cap request is deferred; over- and under-cap both return this same 202.
async function handlePOST(request: Request) {
  enterRequestCompanyContext(); // fresh, unbound company context for this request (first, synchronous statement)
  const body = await request.json().catch(() => null);
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const cookie = request.headers.get("cookie") ?? "";
  const ip = loginClientIp(request);
  if (email) {
    // Typed email (including unknown addresses). sendThrottleKeys trims and lower-cases again; a string that is not
    // a well-formed address still consumes a slot, so every typed address is treated the same.
    if (await reserveSendAttempt(sendThrottleKeys({ email: normaliseAccountEmail(email) ?? email, ip }))) {
      runAfterResponse("verify-email resend", async () => {
        const verifier = await readVerifier(new Request("http://localhost/api/auth/verify-email/resend", { headers: { cookie } }), email);
        if (verifier.accountId) await resendEmailVerification(verifier.accountId, verifier.ticket);
      });
    }
  } else if (requestCookie(request, SESSION_COOKIE_NAME) || requestCookie(request, "gf_session") || requestCookie(request, "__Host-gf_session")) {
    // Signed-in resend (a session cookie is present; the session is validated after the response). An
    // unauthenticated request with a blank or missing email must not queue deferred work.
    runAfterResponse("verify-email resend", async () => {
      const verifier = await readVerifier(new Request("http://localhost/api/auth/verify-email/resend", { headers: { cookie } }), body?.email);
      if (!verifier.accountId) return;
      const address = (await getAccountSummary(verifier.accountId))?.email ?? "";
      if (await reserveSendAttempt(sendThrottleKeys({ email: address, ip }))) {
        await resendEmailVerification(verifier.accountId, verifier.ticket);
      }
    });
  }
  return NextResponse.json({ message: accountMailIsConfigured() ? RESEND_MESSAGE : MAIL_UNCONFIGURED_VERIFY_MESSAGE }, { status: 202 });
}

export const POST = withCompanyRequest(handlePOST);
