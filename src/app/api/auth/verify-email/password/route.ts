import { NextResponse } from "next/server";

import { setPasswordAfterVerification } from "@/lib/auth/accounts/email-verification";
import { hashAccountPassword, passwordProblem, passwordProblemMessage } from "@/lib/auth/accounts/passwords";
import { VERIFY_STEP_COOKIE } from "@/lib/auth/session-config";
import { verifyVerifyStepToken } from "@/lib/auth/session";
import { requestCookie, setVerifyStepCookie, STEP_EXPIRED_MESSAGE } from "@/lib/auth/verify-email-flow";
import { enterRequestCompanyContext, withCompanyRequest } from "@/lib/db/company-context";

// Spec 3.1: after a verification without the signup ticket (or the person's password session) the password was
// cleared; this sets the new one, once, within 10 minutes (the `verify` step cookie), then the person signs in.
async function handlePOST(request: Request) {
  enterRequestCompanyContext(); // fresh, unbound company context for this request (first, synchronous statement)
  const body = await request.json().catch(() => null);
  const step = await verifyVerifyStepToken(requestCookie(request, VERIFY_STEP_COOKIE));
  if (!step) return NextResponse.json({ message: STEP_EXPIRED_MESSAGE }, { status: 400 });
  const password = typeof body?.password === "string" ? body.password : "";
  const problem = passwordProblem(password);
  if (problem) return NextResponse.json({ message: passwordProblemMessage(problem) }, { status: 400 });
  const ok = await setPasswordAfterVerification(step.accountId, step.sv, await hashAccountPassword(password));
  const response = ok
    ? NextResponse.json({ message: "Password set. Sign in with your new password.", next: "/login" })
    : NextResponse.json({ message: STEP_EXPIRED_MESSAGE }, { status: 400 });
  setVerifyStepCookie(response, "", 0);
  return response;
}

export const POST = withCompanyRequest(handlePOST);
