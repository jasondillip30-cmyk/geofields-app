import { NextResponse, type NextRequest } from "next/server";

import { requireActiveApiSession } from "@/lib/auth/api-guard";
import { withCompanyRequest } from "@/lib/db/company-context";
import { employeeAccessFailure } from "@/lib/employee-reviewer-access";
import { leaveCompany } from "@/lib/members";

// Spec 3.3 item 6 (Sentinel B2-12): any member leaves the company of their current session, unless they are its
// last ACTIVE Admin. The membership row stays as REMOVED; its sessions end; audited. Other companies are untouched.
async function handlePOST(request: NextRequest) {
  const auth = await requireActiveApiSession(request);
  if (!auth.ok) return auth.response;
  try {
    return NextResponse.json({ data: await leaveCompany(auth.session.userId) });
  } catch (error) { return employeeAccessFailure(error); }
}

export const POST = withCompanyRequest(handlePOST);
