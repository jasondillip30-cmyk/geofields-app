// Server pages: one helper that checks the session against the DB and enters the company context
// (spec multi-company.md section 2.2). Call it as the FIRST statement of a page that reads data with
// the scoped `prisma` client; without it every scoped query on the page throws.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { resolveActiveSession, type ActiveSessionResult } from "@/lib/auth/active-session";
import { AuthConfigurationError } from "@/lib/auth/secret";
import { verifySessionToken } from "@/lib/auth/session";
import { SESSION_COOKIE_NAME, TWO_FACTOR_ENROLLMENT_PAGE } from "@/lib/auth/session-config";
import { canAccess, type Permission } from "@/lib/auth/permissions";
import type { AuthSession } from "@/lib/auth/session-types";
import { enterRequestCompanyContext } from "@/lib/db/company-context";

async function pageSessionResult(): Promise<ActiveSessionResult> {
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  if (!token) return { status: "missing" };
  try {
    return await resolveActiveSession(await verifySessionToken(token));
  } catch (error) {
    if (error instanceof AuthConfigurationError) return { status: "missing" };
    throw error;
  }
}

/** The checked session, or null (missing, expired, inactive user, enrollment-only, auth not configured). */
export async function getPageSession(): Promise<AuthSession | null> {
  enterRequestCompanyContext(); // must stay the first, synchronous statement
  const active = await pageSessionResult();
  return active.status === "active" ? active.session : null;
}

/** The checked session; redirects to /login when there is none, and an enrollment-only session to 2FA setup. */
export async function requirePageSession(): Promise<AuthSession> {
  enterRequestCompanyContext(); // must stay the first, synchronous statement
  const active = await pageSessionResult();
  if (active.status === "needs_2fa_enrollment") redirect(TWO_FACTOR_ENROLLMENT_PAGE);
  if (active.status !== "active") redirect("/login");
  return active.session;
}

/** Whether the DB-checked session may open a page that needs `permission` (the role is the database's, not the token's). */
export function pageAccessDecision(session: AuthSession, permission: Permission): "ok" | "unauthorized" {
  return canAccess(session.role, permission) ? "ok" : "unauthorized";
}

/**
 * Session check plus permission check for a data page (Sentinel P2 F5). The Edge middleware only knows the role
 * in the token; this reads the role the database has now, so a role changed any way (seed, SQL) is honoured at once.
 * Redirects to /login without a session and to /unauthorized without the permission.
 */
export async function requirePagePermission(permission: Permission): Promise<AuthSession> {
  enterRequestCompanyContext(); // must stay the first, synchronous statement
  const session = await requirePageSession();
  if (pageAccessDecision(session, permission) !== "ok") redirect("/unauthorized");
  return session;
}
