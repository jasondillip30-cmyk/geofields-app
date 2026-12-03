import { NextResponse, type NextRequest } from "next/server";

import { requireApiPermission } from "@/lib/auth/api-guard";
import { withCompanyRequest } from "@/lib/db/company-context";
import { revokeJoinLink } from "@/lib/invites";
import { inviteActor, inviteRuleFailure } from "@/lib/invite-routes";

// Spec 3.3 item 3: revoke a join link (Admin only); effective on the next use. Another company's id is a 404.
async function handleDELETE(request: NextRequest, { params }: { params: Promise<{ linkId: string }> }) {
  const auth = await requireApiPermission(request, "employees:manage");
  if (!auth.ok) return auth.response;
  if (auth.session.role !== "ADMIN") return NextResponse.json({ message: "Only an Admin can manage join links." }, { status: 403 });
  const { linkId } = await params;
  try {
    await revokeJoinLink(inviteActor(auth.session), linkId);
    return NextResponse.json({ ok: true });
  } catch (error) { return inviteRuleFailure(error); }
}

export const DELETE = withCompanyRequest(handleDELETE);
