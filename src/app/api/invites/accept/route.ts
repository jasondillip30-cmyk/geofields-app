import { NextResponse, type NextRequest } from "next/server";

import { acceptInvite, INVITE_FAILURE_MESSAGE } from "@/lib/auth/accounts/joining";
import { requireSignedInAccount } from "@/lib/auth/api-guard";
import { requestClientIp } from "@/lib/auth/sign-in";
import { withCompanyRequest } from "@/lib/db/company-context";

// Spec 3.3 item 2: the signed-in person accepts an email invite (/invite/<token> POSTs here). The account's email
// must be the invited one; the invite link counts as verification of that address (spec 3.1), so an unverified
// account is accepted here and marked verified. One failure message for everything. The page then switches into
// the company through /api/account/switch.
async function handlePOST(request: NextRequest) {
  const auth = await requireSignedInAccount(request);
  if (!auth.ok) return auth.response;
  const body = await request.json().catch(() => null);
  const result = await acceptInvite(auth.accountId, body?.token, { ip: requestClientIp(request) });
  if (!result.ok) return NextResponse.json({ message: INVITE_FAILURE_MESSAGE }, { status: 400 });
  return NextResponse.json({ membershipId: result.membershipId, state: result.state });
}

export const POST = withCompanyRequest(handlePOST);
