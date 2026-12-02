import type { NextRequest } from "next/server";

import { SESSION_COOKIE_NAME } from "@/lib/auth/session-config";
import { verifySessionToken } from "@/lib/auth/session";
import type { AuthSession } from "@/lib/auth/session-types";
import { prisma } from "@/lib/prisma";

export type ActiveSessionResult =
  | { status: "active"; session: AuthSession }
  | { status: "missing" }
  | { status: "inactive" };

/**
 * Re-checks a verified session token against the database (Sentinel H2).
 * A token is only trusted while its user still exists and is active, and the
 * role always comes from the database, so demotions apply on the next request.
 */
export async function resolveActiveSession(session: AuthSession | null): Promise<ActiveSessionResult> {
  if (!session) return { status: "missing" };
  const user = await prisma.user.findUnique({
    where: { id: session.userId },
    select: { id: true, email: true, fullName: true, role: true, isActive: true }
  });
  if (!user) return { status: "missing" };
  if (!user.isActive) return { status: "inactive" };
  return {
    status: "active",
    session: { userId: user.id, email: user.email, name: user.fullName, role: user.role }
  };
}

export async function verifyActiveSessionToken(token: string | null | undefined): Promise<AuthSession | null> {
  if (!token) return null;
  const result = await resolveActiveSession(await verifySessionToken(token));
  return result.status === "active" ? result.session : null;
}

export async function getActiveSessionFromRequest(request: NextRequest): Promise<AuthSession | null> {
  return verifyActiveSessionToken(request.cookies.get(SESSION_COOKIE_NAME)?.value);
}
