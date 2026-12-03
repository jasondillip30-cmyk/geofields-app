import { NextResponse } from "next/server";

import { normaliseAccountEmail, normaliseName, registerAccount } from "@/lib/auth/accounts/accounts";
import { passwordProblem, passwordProblemMessage } from "@/lib/auth/accounts/passwords";
import { requestClientIp } from "@/lib/auth/sign-in";
import { CHECK_EMAIL_MESSAGE, newSignupTicket, setSignupTicketCookie } from "@/lib/auth/signup-ticket";
import { enterRequestCompanyContext, withCompanyRequest } from "@/lib/db/company-context";

// Spec 3.1 signup: first name, surname, email, password. Input problems are a 400 (they say nothing about who has an
// account). Every valid request gets the same 202 "Check your email" after the same work, whether the address is
// new, unverified or already in use (src/lib/auth/accounts/accounts.ts registerAccount). The browser gets the signup
// ticket cookie (src/lib/auth/signup-ticket.ts). No session is issued: the person signs in after verifying.
async function handlePOST(request: Request) {
  enterRequestCompanyContext(); // fresh, unbound company context for this request (first, synchronous statement)
  const body = await request.json().catch(() => null);
  const firstName = normaliseName(body?.firstName);
  const surname = normaliseName(body?.surname);
  const email = normaliseAccountEmail(body?.email);
  const password = typeof body?.password === "string" ? body.password : "";
  if (!firstName || !surname) return NextResponse.json({ message: "Enter your first name and surname." }, { status: 400 });
  if (!email) return NextResponse.json({ message: "Enter a valid email address." }, { status: 400 });
  const problem = passwordProblem(password);
  if (problem) return NextResponse.json({ message: passwordProblemMessage(problem) }, { status: 400 });

  const ticket = newSignupTicket();
  await registerAccount({ email, firstName, surname, password, ticket, ip: requestClientIp(request) });
  const response = NextResponse.json({ message: CHECK_EMAIL_MESSAGE, next: `/verify-email?email=${encodeURIComponent(email)}` }, { status: 202 });
  setSignupTicketCookie(response, ticket);
  return response;
}

export const POST = withCompanyRequest(handlePOST);
