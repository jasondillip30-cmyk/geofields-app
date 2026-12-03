import { NextResponse } from "next/server";

import { normaliseAccountEmail, normaliseName, registerAccount, registerInviteAccount } from "@/lib/auth/accounts/accounts";
import { checkSignupToken } from "@/lib/auth/accounts/joining";
import { hashAccountPassword, passwordProblem, passwordProblemMessage } from "@/lib/auth/accounts/passwords";
import { requestClientIp } from "@/lib/auth/sign-in";
import { SIGNUP_ACCOUNT_EXISTS_MESSAGE, SIGNUP_ACCOUNT_UNVERIFIED_MESSAGE, SIGNUP_INVITE_READY_MESSAGE, SIGNUP_TOKEN_EMAIL_MESSAGE, SIGNUP_TOKEN_INVALID_MESSAGE, SIGNUP_TOKEN_REQUIRED_MESSAGE } from "@/lib/auth/signup-messages";
import { CHECK_EMAIL_MESSAGE, newSignupTicket, setSignupTicketCookie } from "@/lib/auth/signup-ticket";
import { enterRequestCompanyContext, withCompanyRequest } from "@/lib/db/company-context";
import { JOIN_SIGNUP_THROTTLED_MESSAGE, LOGIN_THROTTLED_MESSAGE, loginClientIp, reserveInviteSignupAttempt, reserveJoinSignupAttempt, inviteSignupThrottleKeys, joinSignupThrottleKeys } from "@/lib/db/login-throttle";

// Spec 3.1 signup (+ Wave 1 R2: needs a live invite or join token in the body): first name, surname, email, password. Input problems are a 400 (they say nothing about who has an
// account). Every valid request gets the same 202 "Check your email" after the same work, whether the address is
// new, unverified or already in use (src/lib/auth/accounts/accounts.ts registerAccount). The browser gets the signup
// ticket cookie (src/lib/auth/signup-ticket.ts). No session is issued: the person signs in after verifying.
async function handlePOST(request: Request) {
  enterRequestCompanyContext(); // fresh, unbound company context for this request (first, synchronous statement)
  const body = await request.json().catch(() => null);
  // Wave 1 (R2): a live invite or join token is required (looked at, not used up). Nothing is created or sent without it.
  const tokenCheck = await checkSignupToken({ kind: body?.kind, token: body?.token }, normaliseAccountEmail(body?.email));
  if (!tokenCheck.ok) {
    const [message, code] = tokenCheck.reason === "missing" ? [SIGNUP_TOKEN_REQUIRED_MESSAGE, "SIGNUP_TOKEN_REQUIRED"] : tokenCheck.reason === "email" ? [SIGNUP_TOKEN_EMAIL_MESSAGE, "SIGNUP_TOKEN_EMAIL"] : [SIGNUP_TOKEN_INVALID_MESSAGE, "SIGNUP_TOKEN_INVALID"];
    return NextResponse.json({ message, code }, { status: 400 });
  }
  const firstName = normaliseName(body?.firstName);
  const surname = normaliseName(body?.surname);
  const email = normaliseAccountEmail(body?.email);
  const password = typeof body?.password === "string" ? body.password : "";
  if (!firstName || !surname) return NextResponse.json({ message: "Enter your first name and surname." }, { status: 400 });
  if (!email) return NextResponse.json({ message: "Enter a valid email address." }, { status: 400 });
  const problem = passwordProblem(password);
  if (problem) return NextResponse.json({ message: passwordProblemMessage(problem) }, { status: 400 });

  // Wave 1 (section 9): a live invite bound to this address proves the address (the Admin copied the link to the right person), so the
  // account is created verified and no verification mail is sent. Join links never take this branch (they cannot prove an address).
  if (body?.kind === "invite") {
    // Invite-branch throttle (sie:/sit:/sii:, DROPPABLE-THROTTLE; Sentinel should-fix): 5 per email, 10 per invite token, 60 per IP per hour. Separate from the join branch.
    // Over the cap nothing is created and the answer is a plain 429 (this branch already answers differently per outcome).
    if (!(await reserveInviteSignupAttempt(inviteSignupThrottleKeys({ email, token: body?.token, ip: loginClientIp(request) })))) {
      return NextResponse.json({ message: LOGIN_THROTTLED_MESSAGE, code: "THROTTLED" }, { status: 429 });
    }
    const outcome = await registerInviteAccount({ email, firstName, surname, password, ip: requestClientIp(request) });
    if (outcome === "exists_unverified") return NextResponse.json({ message: SIGNUP_ACCOUNT_UNVERIFIED_MESSAGE, code: "ACCOUNT_EXISTS_UNVERIFIED" }, { status: 409 });
    if (outcome === "exists") return NextResponse.json({ message: SIGNUP_ACCOUNT_EXISTS_MESSAGE, code: "ACCOUNT_EXISTS", next: "/login?next=/invite" }, { status: 409 });
    return NextResponse.json({ message: SIGNUP_INVITE_READY_MESSAGE, verified: true, next: "/login?next=/invite" }, { status: 201 });
  }

  const ticket = newSignupTicket();
  // Join-branch throttle (sje:/sjt:/sji:, DROPPABLE-THROTTLE; Sentinel should-fix): 5 per email, 40 per join token, 30 per IP per hour. Separate from the invite branch.
  // Over the cap nothing is created or sent; the answer is a uniform 429 (same status and body for a new or known email) after the same bcrypt work.
  if (await reserveJoinSignupAttempt(joinSignupThrottleKeys({ email, token: body?.token, ip: loginClientIp(request) }))) {
    await registerAccount({ email, firstName, surname, password, ticket, ip: requestClientIp(request) });
    const response = NextResponse.json({ message: CHECK_EMAIL_MESSAGE, next: `/verify-email?email=${encodeURIComponent(email)}` }, { status: 202 });
    setSignupTicketCookie(response, ticket);
    return response;
  } else {
    await hashAccountPassword(password);
    return NextResponse.json({ message: JOIN_SIGNUP_THROTTLED_MESSAGE, code: "THROTTLED" }, { status: 429 });
  }
}

export const POST = withCompanyRequest(handlePOST);
