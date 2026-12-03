import { NextResponse, type NextRequest } from "next/server";

import { acceptInvite, INVITE_FAILURE_MESSAGE } from "@/lib/auth/accounts/joining";
import { requireSignedInAccount } from "@/lib/auth/api-guard";
import { requestClientIp } from "@/lib/auth/sign-in";
import { withCompanyRequest } from "@/lib/db/company-context";
import { inviteThrottleKeys, LOGIN_THROTTLED_MESSAGE, loginClientIp, releaseInviteAttempt, reserveInviteAttempt } from "@/lib/db/login-throttle";

// Spec 3.3 item 2: the signed-in person accepts an email invite (/invite/<token> POSTs here). The account's email
// must be the invited one; the invite link counts as verification of that address (spec 3.1), so an unverified
// account is accepted here and marked verified. One failure message for everything. The page then switches into
// the company through /api/account/switch.
async function handlePOST(request: NextRequest) {
  const auth = await requireSignedInAccount(request);
  if (!auth.ok) return auth.response;
  const body = await request.json().catch(() => null);
  // Throttle (n:, DROPPABLE-THROTTLE): per client IP and per token, before the token is looked at.
  const throttleKeys = inviteThrottleKeys({ token: body?.token, ip: loginClientIp(request) });
  if (!(await reserveInviteAttempt(throttleKeys))) {
    return NextResponse.json({ message: LOGIN_THROTTLED_MESSAGE }, { status: 429 });
  }
  const result = await acceptInvite(auth.accountId, body?.token, { ip: requestClientIp(request) });
  if (!result.ok) return NextResponse.json({ message: INVITE_FAILURE_MESSAGE }, { status: 400 });
  // Sentinel S2 / Scout F3 (DROPPABLE-THROTTLE): only failures count; a crew can all join with one link.
  await releaseInviteAttempt(throttleKeys);
  // Bore (block 4): someone already a member keeps their role; the page says so (the invite is used up).
  return NextResponse.json({ membershipId: result.membershipId, state: result.state, ...(result.alreadyMember ? { alreadyMemberRole: result.alreadyMember.role } : {}) });
}

export const POST = withCompanyRequest(handlePOST);
