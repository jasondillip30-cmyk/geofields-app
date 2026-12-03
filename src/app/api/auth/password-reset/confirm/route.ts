import { NextResponse } from "next/server";

import { confirmPasswordReset, RESET_FAILURE_MESSAGE } from "@/lib/auth/accounts/password-reset";
import { passwordProblem, passwordProblemMessage } from "@/lib/auth/accounts/passwords";
import { requestClientIp } from "@/lib/auth/sign-in";
import { enterRequestCompanyContext, withCompanyRequest } from "@/lib/db/company-context";

// Spec 3.1 password reset, step 2 (public): the emailed token plus the new password. The /reset-password page POSTs
// here, so a mail scanner opening the link uses nothing. Password rule problems are a 400 that says nothing about the
// token; every token failure is the same 400. No session is issued: every session ended, the person signs in again
// (with the authenticator code if enrolled).
async function handlePOST(request: Request) {
  enterRequestCompanyContext(); // fresh, unbound company context for this request (first, synchronous statement)
  const body = await request.json().catch(() => null);
  const password = typeof body?.password === "string" ? body.password : "";
  const problem = passwordProblem(password);
  if (problem) return NextResponse.json({ message: passwordProblemMessage(problem) }, { status: 400 });
  const result = await confirmPasswordReset(body?.token, password, { ip: requestClientIp(request) });
  if (!result.ok) return NextResponse.json({ message: RESET_FAILURE_MESSAGE }, { status: 400 });
  return NextResponse.json({ message: "Your password was changed. Sign in with the new password.", next: "/login" });
}

export const POST = withCompanyRequest(handlePOST);
