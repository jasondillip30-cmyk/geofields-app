import { NextResponse, type NextRequest } from "next/server";

import { requireApiPermission } from "@/lib/auth/api-guard";
import { withCompanyRequest } from "@/lib/db/company-context";
import { approveMembership } from "@/lib/members";
import { employeeAccessFailure } from "@/lib/employee-reviewer-access";

// Spec 3.3 item 3: an Admin or Manager approves a PENDING membership (from a join link), optionally setting the
// final role within rule 2. Bumps the membership sessionVersion and writes AuditLog.
async function handlePOST(request: NextRequest, { params }: { params: Promise<{ membershipId: string }> }) {
  const auth = await requireApiPermission(request, "employees:manage");
  if (!auth.ok) return auth.response;
  const { membershipId } = await params;
  const body = await request.json().catch(() => null);
  try {
    const approved = await approveMembership(auth.session.userId, membershipId, body?.role);
    return NextResponse.json({ data: approved });
  } catch (error) { return employeeAccessFailure(error); }
}

export const POST = withCompanyRequest(handlePOST);
