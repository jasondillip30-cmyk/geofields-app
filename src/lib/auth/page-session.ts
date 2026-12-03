// Server pages: one helper that checks the session against the DB and enters the company context
// (spec multi-company.md section 2.2). Call it as the FIRST statement of a page that reads data with
// the scoped `prisma` client; without it every scoped query on the page throws.
import { cookies } from "next/headers";
import { redirect } from "next/navigation";

import { resolveActiveSession } from "@/lib/auth/active-session";
import { AuthConfigurationError } from "@/lib/auth/secret";
import { verifySessionToken } from "@/lib/auth/session";
import { SESSION_COOKIE_NAME } from "@/lib/auth/session-config";
import type { AuthSession } from "@/lib/auth/session-types";
import { enterRequestCompanyContext } from "@/lib/db/company-context";

/** The checked session, or null (missing, expired, inactive user, auth not configured). */
export async function getPageSession(): Promise<AuthSession | null> {
  enterRequestCompanyContext(); // must stay the first, synchronous statement
  const token = (await cookies()).get(SESSION_COOKIE_NAME)?.value;
  if (!token) return null;
  try {
    const active = await resolveActiveSession(await verifySessionToken(token));
    return active.status === "active" ? active.session : null;
  } catch (error) {
    if (error instanceof AuthConfigurationError) return null;
    throw error;
  }
}

/** The checked session; redirects to /login when there is none. */
export async function requirePageSession(): Promise<AuthSession> {
  enterRequestCompanyContext(); // must stay the first, synchronous statement
  const session = await getPageSession();
  if (!session) redirect("/login");
  return session;
}
