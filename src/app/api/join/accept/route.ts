import { NextResponse, type NextRequest } from "next/server";

import { JOIN_FAILURE_MESSAGE, acceptJoinLink } from "@/lib/auth/accounts/joining";
import { requireSignedInAccount } from "@/lib/auth/api-guard";
import { requestClientIp } from "@/lib/auth/sign-in";
import { withCompanyRequest } from "@/lib/db/company-context";
import { inviteThrottleKeys, LOGIN_THROTTLED_MESSAGE, loginClientIp, releaseInviteAttempt, reserveInviteAttempt } from "@/lib/db/login-throttle";

// Spec 3.3 item 3: the signed-in person uses a join link (/join/<token> POSTs here). Wave 1 (plan 9, Resend deferred): a
// signed-in account whose email is not verified yet may use it too; it is then always PENDING, and the Admin who approves
// the membership verifies the address. Otherwise PENDING until an Admin approves when the link asks for approval. One
// failure message for everything.
async function handlePOST(request: NextRequest) {
  const auth = await requireSignedInAccount(request);
  if (!auth.ok) return auth.response;
  const body = await request.json().catch(() => null);
  // Throttle (n:, DROPPABLE-THROTTLE): per client IP and per token, before the token is looked at.
  const throttleKeys = inviteThrottleKeys({ token: body?.token, ip: loginClientIp(request) });
  if (!(await reserveInviteAttempt(throttleKeys))) {
    return NextResponse.json({ message: LOGIN_THROTTLED_MESSAGE }, { status: 429 });
  }
  const result = await acceptJoinLink(auth.accountId, body?.token, { ip: requestClientIp(request) });
  if (!result.ok) return NextResponse.json({ message: JOIN_FAILURE_MESSAGE }, { status: 400 });
  // Sentinel S2 / Scout F3 (DROPPABLE-THROTTLE): only failures count; a crew can all join with one link.
  await releaseInviteAttempt(throttleKeys);
  // Scout F8: an existing ACTIVE member sees "already a member as <role>" (join-shared.tsx), like an invite.
  return NextResponse.json({ membershipId: result.membershipId, state: result.state, ...(result.alreadyMember ? { alreadyMemberRole: result.alreadyMember.role } : {}) });
}

export const POST = withCompanyRequest(handlePOST);
