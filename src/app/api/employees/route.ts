import { NextResponse, type NextRequest } from "next/server";

import { normaliseAccountEmail } from "@/lib/auth/accounts/accounts";
import { accountEmails, accountsEmailVerified } from "@/lib/auth/accounts/memberships";
import { requireApiPermission } from "@/lib/auth/api-guard";
import { parseMemberRole } from "@/lib/auth/member-rules";
import { requireCompanyId, withCompanyRequest } from "@/lib/db/company-context";
import { INVITE_SEND_THROTTLED_MESSAGE, inviteSendThrottleKeys, reserveInviteSend } from "@/lib/db/login-throttle";
import { createInvite, INVITE_SENT_MESSAGE } from "@/lib/invites";
import { inviteActor, inviteRuleFailure } from "@/lib/invite-routes";
import { prisma } from "@/lib/prisma";

// Spec 3.3 / section 10 item 6: joining is only by admin action. GET lists the company's memberships with their
// status and the sign-in email of the linked account; POST is "create invite" (no admin-set passwords, no
// prisma.user.create): the person picks their own password when they accept.
async function handleGET(request: NextRequest) {
  const auth = await requireApiPermission(request, "employees:view");
  if (!auth.ok) {
    return auth.response;
  }

  const rows = await prisma.user.findMany({
    where: { status: { not: "REMOVED" } },
    orderBy: { createdAt: "desc" },
    select: {
      id: true,
      accountId: true,
      fullName: true,
      email: true,
      role: true,
      status: true,
      isActive: true,
      isSafetyReviewer: true,
      phone: true,
      title: true,
      profileImageUrl: true,
      currentAssignment: true,
      createdAt: true
    }
  });
  const emails = await accountEmails(rows.flatMap((r) => (r.accountId ? [r.accountId] : [])));
  const verified = await accountsEmailVerified(rows.flatMap((r) => (r.accountId ? [r.accountId] : [])));
  const data = rows.map(({ accountId, email, ...row }) => ({ ...row, email: (accountId && emails.get(accountId)) || email, emailVerified: Boolean(accountId && verified.get(accountId)) }));
  return NextResponse.json({ data });
}

async function handlePOST(request: NextRequest) {
  const auth = await requireApiPermission(request, "employees:manage");
  if (!auth.ok) {
    return auth.response;
  }

  const body = await request.json().catch(() => null);
  if (body?.password !== undefined && body?.password !== null && body?.password !== "") {
    return NextResponse.json({ message: "Passwords are not set here. The person chooses their own when they accept the invite." }, { status: 400 });
  }
  if (body?.isSafetyReviewer === true) {
    return NextResponse.json({ message: "Safety reviewer access is given after the person joins." }, { status: 400 });
  }
  const email = normaliseAccountEmail(body?.email);
  const role = body?.role === undefined ? "FIELD" : parseMemberRole(body.role);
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

export const GET = withCompanyRequest(handleGET);
export const POST = withCompanyRequest(handlePOST);
