import { NextResponse, type NextRequest } from "next/server";

import { revokeLoginSession } from "@/lib/auth/accounts/login-sessions";
import { AuthConfigurationError } from "@/lib/auth/secret";
import { clearSessionCookie, getSessionFromRequest } from "@/lib/auth/session";
import { enterRequestCompanyContext, withCompanyRequest } from "@/lib/db/company-context";

// Spec 3.2: logout revokes the LoginSession row, so a copied cookie dies with it (not only the browser's copy).
async function handlePOST(request: NextRequest) {
  enterRequestCompanyContext(); // must stay the first, synchronous statement
  try {
    const session = await getSessionFromRequest(request); // signature only: any live row of this token is revoked
    if (session) await revokeLoginSession(session.jti);
  } catch (error) {
    if (!(error instanceof AuthConfigurationError)) throw error;
  }
  const response = NextResponse.json({ ok: true });
  clearSessionCookie(response);
  return response;
}

export const POST = withCompanyRequest(handlePOST);
