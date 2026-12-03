import { NextResponse, type NextRequest } from "next/server";

import { requireApiPermission } from "@/lib/auth/api-guard";
import { withCompanyRequest } from "@/lib/db/company-context";
import { employeeAccessFailure } from "@/lib/employee-reviewer-access";
import { denyMembership } from "@/lib/members";

// Spec 3.3 item 3 (Sentinel B2-12): an Admin or Manager turns down a PENDING member (from a join link). The row
// stays as REMOVED (a later join-link use is PENDING again, B2-11); rule 2 applies; audited.
async function handlePOST(request: NextRequest, { params }: { params: Promise<{ membershipId: string }> }) {
  const auth = await requireApiPermission(request, "employees:manage");
  if (!auth.ok) return auth.response;
  const { membershipId } = await params;
  try {
    return NextResponse.json({ data: await denyMembership(auth.session.userId, membershipId) });
  } catch (error) { return employeeAccessFailure(error); }
}

export const POST = withCompanyRequest(handlePOST);
