// Email verification routes (spec 3.1), shared parts. Who is verifying: the signed-in account (either cookie kind),
// otherwise the address typed on the page. Proof that the verifier set the current password: the signup ticket
// cookie, or a password session of that same account. Without either, the verification clears the password
// (src/lib/auth/accounts/email-verification.ts) and the browser gets the 10-minute set-password step.
import { NextResponse } from "next/server";

import { findAccountForLogin, getAccountLanding, normaliseAccountEmail } from "@/lib/auth/accounts/accounts";
import { accountSessionVersionOf, VERIFY_FAILURE_MESSAGE, type VerifyOwnerProof, type VerifyResult } from "@/lib/auth/accounts/email-verification";
import { revokeLoginSession, SessionIssueError, type Amr } from "@/lib/auth/accounts/login-sessions";
import { resolveSignedIn } from "@/lib/auth/active-session";
import { SESSION_COOKIE_NAME, VERIFY_STEP_COOKIE, VERIFY_STEP_TTL_SECONDS } from "@/lib/auth/session-config";
import { clearSessionCookie, signVerifyStepToken } from "@/lib/auth/session";
import { completeSignIn, requestClientIp } from "@/lib/auth/sign-in";
import { clearSignupTicketCookie, readSignupTicket } from "@/lib/auth/signup-ticket";

export { MAIL_UNCONFIGURED_VERIFY_MESSAGE, RESEND_MESSAGE } from "@/lib/auth/verify-email-messages";
export const STEP_EXPIRED_MESSAGE = "This step has expired. Sign in, or ask for a password reset.";

export function requestCookie(request: Request, name: string): string | null {
  for (const part of (request.headers.get("cookie") || "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) return rest.join("=") || null;
  }
  return null;
}

export type Verifier = {
  accountId: string | null;
  signedIn: { accountId: string; jti: string; amr: Amr[]; kind: "account" | "session" } | null;
  ticket: string | null;
  proof: VerifyOwnerProof;
};

/** `email` is used when nobody is signed in, or the signed-in account is already verified (the code path; the link names its own account). */
export async function readVerifier(request: Request, email?: unknown): Promise<Verifier> {
  const signed = await resolveSignedIn(requestCookie(request, SESSION_COOKIE_NAME));
  const signedIn =
    signed.status === "account"
      ? { accountId: signed.session.accountId, jti: signed.session.jti, amr: signed.session.amr, kind: "account" as const }
      : (signed.status === "active" || signed.status === "needs_2fa_enrollment") && signed.session.accountId
        ? { accountId: signed.session.accountId, jti: signed.session.jti, amr: signed.session.amr, kind: "session" as const }
        : null;
  let accountId = signedIn?.accountId ?? null;
  // Block 7 (Scout F12): a signed-in account whose address is already verified has no code to enter, so a typed address
  // can only mean someone else's (signed up from an invite in this tab while another person was signed in). Then the
  // typed address names the account, like the link names its own, and the answer is the same ("/login"). An unverified
  // signed-in account keeps spec 3.1: the code is for that account and a typed address is ignored.
  if (accountId && email !== undefined && (await getAccountLanding(accountId))?.emailVerifiedAt) accountId = null;
  if (!accountId && email !== undefined) {
    const normalised = normaliseAccountEmail(email);
    accountId = normalised ? (await findAccountForLogin(normalised))?.id ?? null : null;
  }
  return {
    accountId,
    signedIn,
    ticket: readSignupTicket(request),
    proof: signedIn?.amr.includes("pwd") ? { signedInAccountId: signedIn.accountId } : {}
  };
}

export function verificationFailed() {
  return NextResponse.json({ message: VERIFY_FAILURE_MESSAGE }, { status: 400 });
}

export function setVerifyStepCookie(response: NextResponse, value: string, maxAge = VERIFY_STEP_TTL_SECONDS) {
  response.cookies.set({
    name: VERIFY_STEP_COOKIE,
    value,
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/api/auth/verify-email",
    maxAge
  });
}

/**
 * Scout block-5 F9: someone who signed up in this browser (the signup ticket matched, so `requiresNewPassword` is
 * false), is not signed in, and has just proved the mailbox (code or link) has shown both things a password sign-in
 * shows: the password they chose here and the address. So they land signed in (a `pwd` session, like POST
 * /api/auth/login) instead of being sent to /login to type the same password again; an invite or join link they came
 * from can then finish in this tab. Everything else is the sign-in's own rules: a company session for an enterable
 * membership else the account session; Admin/Manager 2FA enrolment (`next` /account/security) comes from
 * completeSignIn. An account that already has an authenticator (a legacy unverified account) goes to /login for the
 * full second-factor step; a disabled account, an account without a password, or a session that cannot be issued also falls back to /login.
 */
async function signInAfterTicketVerification(request: Request, accountId: string): Promise<NextResponse> {
  const fallback = () => NextResponse.json({ verified: true, next: "/login" });
  const account = await getAccountLanding(accountId);
  // Block 7 (Sentinel should-fix): this session is only for someone who just proved both the password they chose here and the
  // address. An account without a password (taken back by a Google sign-in, or cleared) has not shown the first, so it goes to /login.
  if (!account || account.disabledAt || account.totpEnrolledAt || !account.hasPassword) return fallback();
  try {
    return await completeSignIn({ accountId, amr: ["pwd"], ip: requestClientIp(request), event: "login", extra: { verified: true } });
  } catch (error) {
    if (!(error instanceof SessionIssueError)) throw error;
    return fallback();
  }
}

/**
 * The answer after a code or link check. Failure: one 400. Password cleared: the set-password step (and no session:
 * every session ended). Otherwise: a signed-in `account` session is re-issued (its company choice may change now that
 * the email is verified), a company session carries on, and a browser that is not signed in but holds the matching signup ticket is signed in (F9, below).
 */
export async function answerVerification(request: Request, verifier: Verifier, result: VerifyResult): Promise<NextResponse> {
  if (!result.ok) return verificationFailed();
  if (result.requiresNewPassword) {
    const sv = await accountSessionVersionOf(result.accountId);
    if (sv === null) return verificationFailed();
    const response = NextResponse.json({ verified: true, setPassword: true, next: null });
    setVerifyStepCookie(response, await signVerifyStepToken({ accountId: result.accountId, sv }));
    if (verifier.signedIn) clearSessionCookie(response);
    clearSignupTicketCookie(response);
    return response;
  }
  let response: NextResponse;
  const own = verifier.signedIn?.accountId === result.accountId ? verifier.signedIn : null;
  if (own?.kind === "account") {
    try {
      response = await completeSignIn({ accountId: own.accountId, amr: own.amr, ip: requestClientIp(request), extra: { verified: true } });
      await revokeLoginSession(own.jti);
    } catch (error) {
      if (!(error instanceof SessionIssueError)) throw error;
      response = NextResponse.json({ verified: true, next: "/login" });
    }
  } else if (own) {
    response = NextResponse.json({ verified: true, next: null });
  } else if (!verifier.signedIn) {
    response = await signInAfterTicketVerification(request, result.accountId);
  } else {
    response = NextResponse.json({ verified: true, next: "/login" });
  }
  clearSignupTicketCookie(response);
  return response;
}
