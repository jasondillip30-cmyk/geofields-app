import { NextResponse, type NextRequest } from "next/server";

import { requireApiPermission } from "@/lib/auth/api-guard";
import { parseMemberRole } from "@/lib/auth/member-rules";
import { withCompanyRequest } from "@/lib/db/company-context";
import { createJoinLink, listJoinLinks, parseJoinLinkInput } from "@/lib/invites";
import { inviteActor, inviteRuleFailure } from "@/lib/invite-routes";

// Spec 3.3 item 3: revocable join links, Admin only. The token is returned once (as `path`) for the Admin to share.
async function handleGET(request: NextRequest) {
  const auth = await requireApiPermission(request, "employees:manage");
  if (!auth.ok) return auth.response;
  if (auth.session.role !== "ADMIN") return NextResponse.json({ message: "Only an Admin can manage join links." }, { status: 403 });
  return NextResponse.json({ data: await listJoinLinks() });
}

async function handlePOST(request: NextRequest) {
  const auth = await requireApiPermission(request, "employees:manage");
  if (!auth.ok) return auth.response;
  if (auth.session.role !== "ADMIN") return NextResponse.json({ message: "Only an Admin can manage join links." }, { status: 403 });
  const body = await request.json().catch(() => null);
  const role = parseMemberRole(body?.role);
  if (!role) return NextResponse.json({ message: "Choose a role." }, { status: 400 });
  try {
    const link = await createJoinLink(inviteActor(auth.session), parseJoinLinkInput(body, role));
    return NextResponse.json({ data: link }, { status: 201 });
  } catch (error) { return inviteRuleFailure(error); }
}

export const GET = withCompanyRequest(handleGET);
export const POST = withCompanyRequest(handlePOST);
