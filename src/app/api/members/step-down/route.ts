import { NextResponse, type NextRequest } from "next/server";

import { requireActiveApiSession } from "@/lib/auth/api-guard";
import { reissueSession } from "@/lib/auth/account-route";
import { withCompanyRequest } from "@/lib/db/company-context";
import { employeeAccessFailure } from "@/lib/employee-reviewer-access";
import { adminStepDownState, stepDownAdmin } from "@/lib/members";

// Give up admin (Jason, Dec 5; spec 3.3 rule 4): an Admin steps down to { role } in the company of the session,
// refused (409) for the last ACTIVE Admin. The membership sessionVersion is bumped, so the caller's session is
// re-issued with the new role (the old token stops working). GET tells the panel whether stepping down is possible.
async function handleGET(request: NextRequest) {
  const auth = await requireActiveApiSession(request);
  if (!auth.ok) return auth.response;
  return NextResponse.json({ data: await adminStepDownState(auth.session.userId) }, { headers: { "Cache-Control": "no-store" } });
}

async function handlePOST(request: NextRequest) {
  const auth = await requireActiveApiSession(request);
  if (!auth.ok) return auth.response;
  const body = (await request.json().catch(() => null)) as { role?: unknown } | null;
  try {
    const data = await stepDownAdmin(auth.session.userId, body?.role);
    return reissueSession(NextResponse.json({ data }), auth.session, auth.session.amr);
  } catch (error) { return employeeAccessFailure(error); }
}

export const GET = withCompanyRequest(handleGET);
export const POST = withCompanyRequest(handlePOST);
