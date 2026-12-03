import { NextResponse, type NextRequest } from "next/server";

import { requireApiPermission } from "@/lib/auth/api-guard";
import { withCompanyRequest } from "@/lib/db/company-context";
import { employeeAccessFailure } from "@/lib/employee-reviewer-access";
import { issueMemberResetLink } from "@/lib/members";

// Wave 1 (staff-batch-plan section 9, Resend deferred): an Admin makes a password reset link for an ACTIVE member of their own company
// and copies it to the person (Employees page). 24 hours, single use, revokes the account's other live reset links. The link comes
// back once, never cached, never logged; nothing is mailed. Admin only (404 for another company's member).
async function handlePOST(request: NextRequest, { params }: { params: Promise<{ membershipId: string }> }) {
  const auth = await requireApiPermission(request, "employees:manage");
  if (!auth.ok) return auth.response;
  const { membershipId } = await params;
  try {
    return NextResponse.json({ data: await issueMemberResetLink(auth.session.userId, membershipId) }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return employeeAccessFailure(error); }
}

export const POST = withCompanyRequest(handlePOST);
