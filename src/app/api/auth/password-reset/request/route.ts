import { NextResponse } from "next/server";

import { normaliseAccountEmail } from "@/lib/auth/accounts/accounts";
import { runAfterResponse } from "@/lib/after-response";
import { RESET_REQUEST_MESSAGE, requestPasswordReset } from "@/lib/auth/accounts/password-reset";
import { requestClientIp } from "@/lib/auth/sign-in";
import { enterRequestCompanyContext, withCompanyRequest } from "@/lib/db/company-context";
import { loginClientIp, reserveSendAttempt, sendThrottleKeys } from "@/lib/db/login-throttle";

// Spec 3.1 password reset, step 1 (public): one 202 with the same message for every well-formed address, whether or
// not it has an account, and whatever the per-account limits decided. The link is mailed (stub until Resend).
// Sentinel B2-03: the lookup, issue and send all run after the response (runAfterResponse), so a known and an
// unknown address take the same path and time here, and a mail provider error cannot become a 500.
async function handlePOST(request: Request) {
  enterRequestCompanyContext(); // fresh, unbound company context for this request (first, synchronous statement)
  const body = await request.json().catch(() => null);
  const email = normaliseAccountEmail(body?.email);
  if (!email) return NextResponse.json({ message: "Enter a valid email address." }, { status: 400 });
  // Send throttle (s:, spec 3.1: signup, re-send and reset share it; DROPPABLE-THROTTLE): over the cap nothing is
  // issued or mailed, and the answer is the same.
  if (await reserveSendAttempt(sendThrottleKeys({ email, ip: loginClientIp(request) }))) {
    const ip = requestClientIp(request);
    runAfterResponse("password reset request", () => requestPasswordReset(email, { ip }));
  }
  return NextResponse.json({ message: RESET_REQUEST_MESSAGE }, { status: 202 });
}

export const POST = withCompanyRequest(handlePOST);
