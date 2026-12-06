import { NextResponse, type NextRequest } from "next/server";

import { normaliseAccountEmail } from "@/lib/auth/accounts/accounts";
import { requireApiPermission } from "@/lib/auth/api-guard";
import { parseMemberRole } from "@/lib/auth/member-rules";
import { requireCompanyId, withCompanyRequest } from "@/lib/db/company-context";
import { INVITE_SEND_THROTTLED_MESSAGE, inviteSendThrottleKeys, reserveInviteSend } from "@/lib/db/login-throttle";
import { createInvite, INVITE_SENT_MESSAGE, listOpenInvites, revokeInvite } from "@/lib/invites";
import { inviteActor, inviteRuleFailure } from "@/lib/invite-routes";

// Spec 3.3 item 1: invites (copied links) into the caller's company (Admins and Managers; rule 2 on the role). The answer
// is the same "Invite created." answer whether or not the address has an account anywhere or is already a member.
async function handleGET(request: NextRequest) {
  const auth = await requireApiPermission(request, "employees:manage");
  if (!auth.ok) return auth.response;
  return NextResponse.json({ data: await listOpenInvites() });
}

async function handlePOST(request: NextRequest) {
  const auth = await requireApiPermission(request, "employees:manage");
  if (!auth.ok) return auth.response;
  const body = await request.json().catch(() => null);
  const email = normaliseAccountEmail(body?.email);
  const role = parseMemberRole(body?.role);
  if (!email) return NextResponse.json({ message: "Enter a valid email address." }, { status: 400 });
  if (!role) return NextResponse.json({ message: "Choose a role." }, { status: 400 });
  // Invite send caps (Sentinel B2-04; DROPPABLE-THROTTLE): 20 per member per hour, 100 per company per day.
  if (!(await reserveInviteSend(inviteSendThrottleKeys({ companyId: requireCompanyId("invite send"), actorId: auth.session.userId })))) {
    return NextResponse.json({ message: INVITE_SEND_THROTTLED_MESSAGE }, { status: 429 });
  }
  try {
    const created = await createInvite(inviteActor(auth.session), email, role);
    // Wave 1 (plan 9): the link comes back once, for the Admin / Manager to copy to the person (never logged; not cached).
    return NextResponse.json(
      { message: INVITE_SENT_MESSAGE, ...(created ? { linkPath: created.linkPath, expiresAt: created.expiresAt.toISOString(), ...(created.emailSent ? {} : { emailSent: false }) } : {}) },
      { status: 202, headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) { return inviteRuleFailure(error); }
}

async function handleDELETE(request: NextRequest) {
  const auth = await requireApiPermission(request, "employees:manage");
  if (!auth.ok) return auth.response;
  const body = await request.json().catch(() => null);
  if (typeof body?.inviteId !== "string") return NextResponse.json({ message: "inviteId is required." }, { status: 400 });
  try {
    await revokeInvite(inviteActor(auth.session), body.inviteId);
    return NextResponse.json({ ok: true });
  } catch (error) { return inviteRuleFailure(error); }
}

export const GET = withCompanyRequest(handleGET);
export const POST = withCompanyRequest(handlePOST);
export const DELETE = withCompanyRequest(handleDELETE);
