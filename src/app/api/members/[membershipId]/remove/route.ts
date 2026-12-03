import { NextResponse, type NextRequest } from "next/server";

import { requireApiPermission } from "@/lib/auth/api-guard";
import { withCompanyRequest } from "@/lib/db/company-context";
import { employeeAccessFailure } from "@/lib/employee-reviewer-access";
import { removeMembership } from "@/lib/members";

// Spec 3.3 item 6 (Sentinel B2-12): an Admin or Manager removes an ACTIVE member. The row stays (status REMOVED);
// rule 2, rule 3 and the last-Admin guard apply; sessions end at once; audited.
async function handlePOST(request: NextRequest, { params }: { params: Promise<{ membershipId: string }> }) {
  const auth = await requireApiPermission(request, "employees:manage");
  if (!auth.ok) return auth.response;
  const { membershipId } = await params;
  try {
    return NextResponse.json({ data: await removeMembership(auth.session.userId, membershipId) });
  } catch (error) { return employeeAccessFailure(error); }
}

export const POST = withCompanyRequest(handlePOST);
