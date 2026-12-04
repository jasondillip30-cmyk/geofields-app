import { NextResponse, type NextRequest } from "next/server";

import { resolveActiveSessionToken } from "@/lib/auth/active-session";
import { AuthConfigurationError } from "@/lib/auth/secret";
import { SESSION_COOKIE_NAME } from "@/lib/auth/session-config";
import { runAsCompany, withCompanyRequest } from "@/lib/db/company-context";
import { canSeeCosts } from "@/lib/cost-visibility-server";

async function handleGET(request: NextRequest) {
  let active;
  try {
    active = await resolveActiveSessionToken(request.cookies.get(SESSION_COOKIE_NAME)?.value);
  } catch (error) {
    if (error instanceof AuthConfigurationError) {
      return NextResponse.json(
        { message: "Server auth configuration error: missing AUTH_SECRET." },
        { status: 500 }
      );
    }
    throw error;
  }

  if (active.status !== "active" && active.status !== "needs_2fa_enrollment") {
    return NextResponse.json({ message: "Unauthorized" }, { status: 401 });
  }
  const { session } = active;
  // dec4 §1: screens hide cost figures and money pages when the cost toggle is OFF for this role (the APIs enforce it independently).
  const costsVisible = session.companyId ? await runAsCompany(session.companyId, () => canSeeCosts(session.role)) : false;

  return NextResponse.json({
    user: {
      id: session.userId,
      userId: session.userId,
      membershipId: session.membershipId,
      accountId: session.accountId,
      companyId: session.companyId,
      email: session.email,
      name: session.name,
      role: session.role,
      costsVisible
    },
    // Spec 3.2: an Admin or Manager without an authenticator must set it up before anything else.
    needs2faEnrollment: active.status === "needs_2fa_enrollment"
  });
}

export const GET = withCompanyRequest(handleGET);
