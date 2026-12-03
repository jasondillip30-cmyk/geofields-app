import { NextResponse, type NextRequest } from "next/server";

import { requireApiPermission } from "@/lib/auth/api-guard";
import { withCompanyRequest } from "@/lib/db/company-context";
import { employeeAccessFailure } from "@/lib/employee-reviewer-access";
import { verifyMemberEmail } from "@/lib/members";

// Sentinel S5: an Admin marks the email of an ACTIVE member of their own company verified (for members a Manager approved, whose
// approval does not verify). Same transaction as its audit row; Admin only; another company's member is a 404.
async function handlePOST(request: NextRequest, { params }: { params: Promise<{ membershipId: string }> }) {
  const auth = await requireApiPermission(request, "employees:manage");
  if (!auth.ok) return auth.response;
  const { membershipId } = await params;
  try {
    return NextResponse.json({ data: await verifyMemberEmail(auth.session.userId, membershipId) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return employeeAccessFailure(error); }
}

export const POST = withCompanyRequest(handlePOST);
