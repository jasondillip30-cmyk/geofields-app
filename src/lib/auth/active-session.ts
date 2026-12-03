import type { NextRequest } from "next/server";

import { SESSION_COOKIE_NAME } from "@/lib/auth/session-config";
import { verifySessionToken } from "@/lib/auth/session";
import type { AuthSession } from "@/lib/auth/session-types";
import { bindRequestCompany, enterRequestCompanyContext } from "@/lib/db/company-context";
import { unscopedPrisma } from "@/lib/db/unscoped";

export type ActiveSessionResult =
  | { status: "active"; session: AuthSession }
  | { status: "missing" }
  | { status: "inactive" }
  | { status: "company_inactive" };

/**
 * Re-checks a verified session token against the database on every request (Sentinel H2; multi-company
 * spec 3.2). A token is only trusted while:
 * - its user still exists and is active (inactive keeps its own 403);
 * - the user's company is the token's company (a token can never hop companies);
 * - the token's session version equals User.sessionVersion (bumped on role change, deactivation,
 *   password change);
 * - the company is ACTIVE (anything else is "company_inactive"; lock-state pages come later).
 * The role always comes from the database. On success the request's company context is bound to that
 * company, so the scoped `prisma` client works for the rest of the request. Entry points must call
 * enterRequestCompanyContext() first (see api-guard.ts); without it nothing is bound and scoped queries throw.
 */
export async function resolveActiveSession(session: AuthSession | null): Promise<ActiveSessionResult> {
  if (!session) return { status: "missing" };
  // Unscoped (allowlisted): the request has no company until this check passes. Filtered by the token's
  // company, so another company's user id finds nothing.
  const user = await unscopedPrisma.user.findFirst({
    where: { id: session.userId, companyId: session.companyId },
    select: {
      id: true,
      email: true,
      fullName: true,
      role: true,
      isActive: true,
      companyId: true,
      sessionVersion: true,
      company: { select: { status: true } }
    }
  });
  if (!user || user.companyId !== session.companyId) return { status: "missing" };
  if (!user.isActive) return { status: "inactive" }; // before the version check: keeps the deactivated-user 403s
  if (user.sessionVersion !== session.sv) return { status: "missing" };
  if (user.company.status !== "ACTIVE") return { status: "company_inactive" };
  bindRequestCompany(user.companyId);
  return {
    status: "active",
    session: { userId: user.id, email: user.email, name: user.fullName, role: user.role, companyId: user.companyId, sv: user.sessionVersion }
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
