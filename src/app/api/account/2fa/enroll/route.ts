import type { NextRequest } from "next/server";

import { requireAccountApiSession } from "@/lib/auth/api-guard";
import { accountJson } from "@/lib/auth/account-route";
import { beginTotpEnrollment } from "@/lib/auth/accounts/two-factor";
import { withCompanyRequest } from "@/lib/db/company-context";

// Spec 3.1: start authenticator setup. Nothing is stored yet: the secret travels (encrypted) in a 10-minute signed
// ticket that /confirm needs with the first code. The secret goes only to this browser (shown once, never logged).
async function handlePOST(request: NextRequest) {
  const auth = await requireAccountApiSession(request);
  if (!auth.ok) return auth.response;
  const started = await beginTotpEnrollment(auth.session.accountId);
  if (started.alreadyEnrolled) return accountJson({ message: "An authenticator app is already set up." }, 409);
  return accountJson({ ticket: started.ticket, secret: started.secret, otpauthUri: started.otpauthUri });
}

export const POST = withCompanyRequest(handlePOST);
