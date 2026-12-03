import { NextResponse, type NextRequest } from "next/server";

import { revokeLoginSession } from "@/lib/auth/accounts/login-sessions";
import { AuthConfigurationError } from "@/lib/auth/secret";
import { clearSessionCookie, verifyAnySessionToken } from "@/lib/auth/session";
import { SESSION_COOKIE_NAME } from "@/lib/auth/session-config";
import { enterRequestCompanyContext, withCompanyRequest } from "@/lib/db/company-context";

// Spec 3.2: logout revokes the LoginSession row, so a copied cookie dies with it (not only the browser's copy).
async function handlePOST(request: NextRequest) {
  enterRequestCompanyContext(); // must stay the first, synchronous statement
  try {
    const token = request.cookies.get(SESSION_COOKIE_NAME)?.value;
    const session = token ? await verifyAnySessionToken(token) : null; // signature only: a company or account session
    if (session) await revokeLoginSession(session.jti);
  } catch (error) {
    if (!(error instanceof AuthConfigurationError)) throw error;
  }
  const response = NextResponse.json({ ok: true });
  clearSessionCookie(response);
  return response;
}

export const POST = withCompanyRequest(handlePOST);
