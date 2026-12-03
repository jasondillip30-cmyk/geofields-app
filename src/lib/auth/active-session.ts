import type { NextRequest } from "next/server";

import { SESSION_COOKIE_NAME } from "@/lib/auth/session-config";
import { verifySessionToken } from "@/lib/auth/session";
import type { AuthSession } from "@/lib/auth/session-types";
import { bindRequestCompany, enterRequestCompanyContext } from "@/lib/db/company-context";
import { unscopedPrisma } from "@/lib/db/unscoped";

export type ActiveSessionResult =
  | { status: "active"; session: AuthSession }
  | { status: "missing" }
  | { status: "inactive" };

/**
 * Re-checks a verified session token against the database (Sentinel H2).
 * A token is only trusted while its user still exists and is active, and the
 * role always comes from the database, so demotions apply on the next request.
 * On success the request's company context is bound to the user's company (multi-company phase 2), so
 * the scoped `prisma` client works for the rest of the request. Entry points must call
 * enterRequestCompanyContext() first (see api-guard.ts); without it nothing is bound and scoped queries throw.
 */
export async function resolveActiveSession(session: AuthSession | null): Promise<ActiveSessionResult> {
  if (!session) return { status: "missing" };
  // Unscoped: the company is not known until this row is read (phase 2 step 3 moves it into the token).
  const user = await unscopedPrisma.user.findUnique({
    where: { id: session.userId },
    select: { id: true, email: true, fullName: true, role: true, isActive: true, companyId: true }
  });
  if (!user) return { status: "missing" };
  if (!user.isActive) return { status: "inactive" };
  bindRequestCompany(user.companyId);
  return {
    status: "active",
    session: { userId: user.id, email: user.email, name: user.fullName, role: user.role }
  };
}

export async function verifyActiveSessionToken(token: string | null | undefined): Promise<AuthSession | null> {
  enterRequestCompanyContext(); // must stay the first, synchronous statement
  if (!token) return null;
  const result = await resolveActiveSession(await verifySessionToken(token));
  return result.status === "active" ? result.session : null;
}

export async function getActiveSessionFromRequest(request: NextRequest): Promise<AuthSession | null> {
  enterRequestCompanyContext(); // must stay the first, synchronous statement
  return verifyActiveSessionToken(request.cookies.get(SESSION_COOKIE_NAME)?.value);
}
