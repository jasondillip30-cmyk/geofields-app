import type { NextRequest } from "next/server";

import { requireSignedInAccount } from "@/lib/auth/api-guard";
import { requestClientIp, switchCompany } from "@/lib/auth/sign-in";
import { withCompanyRequest } from "@/lib/db/company-context";

// Spec 3.2: switch into another of the caller's memberships (from the picker or the switcher). Company or `account`
// session; the current LoginSession is revoked and a new company session replaces the cookie.
async function handlePOST(request: NextRequest) {
  const auth = await requireSignedInAccount(request);
  if (!auth.ok) return auth.response;
  const body = await request.json().catch(() => null);
  const current = auth.company ?? auth.account!;
  return switchCompany({ accountId: auth.accountId, currentJti: current.jti, amr: current.amr, membershipId: body?.membershipId, ip: requestClientIp(request) });
}

export const POST = withCompanyRequest(handlePOST);
