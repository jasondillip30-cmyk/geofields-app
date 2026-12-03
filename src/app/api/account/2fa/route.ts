import type { NextRequest } from "next/server";

import { requireAccountApiSession } from "@/lib/auth/api-guard";
import { accountJson } from "@/lib/auth/account-route";
import { getTwoFactorStatus } from "@/lib/auth/accounts/two-factor";
import { withCompanyRequest } from "@/lib/db/company-context";

// Spec 3.1: the signed-in person's authenticator state (also for an enrollment-only session).
async function handleGET(request: NextRequest) {
  const auth = await requireAccountApiSession(request);
  if (!auth.ok) return auth.response;
  return accountJson({ ...(await getTwoFactorStatus(auth.session.accountId)), enrollmentRequired: auth.enrollmentOnly });
}

export const GET = withCompanyRequest(handleGET);
