// Shared bits of the /api/account/* routes (spec 3.1/3.2): no-store JSON, and re-issuing the caller's session after
// an Account.sessionVersion bump (2FA enrol, regenerate, disable end every session of the person).
import { NextResponse } from "next/server";

import { SessionIssueError } from "@/lib/auth/accounts/login-sessions";
import { clearSessionCookie, setSessionCookie, signSessionToken } from "@/lib/auth/session";
import type { AuthSession, SessionAmr } from "@/lib/auth/session-types";

export function accountJson(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

/** A fresh session for the same membership (new LoginSession row, current counters), or the cookie cleared. */
export async function reissueSession(response: NextResponse, session: AuthSession, amr: SessionAmr[]) {
  try {
    const { token } = await signSessionToken({ membershipId: session.membershipId, accountId: session.accountId, amr });
    setSessionCookie(response, token);
  } catch (error) {
    if (!(error instanceof SessionIssueError)) throw error;
    clearSessionCookie(response);
  }
  return response;
}
