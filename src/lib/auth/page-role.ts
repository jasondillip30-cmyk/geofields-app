import { cookies } from "next/headers";

import { AuthConfigurationError } from "@/lib/auth/secret";
import { SESSION_COOKIE_NAME } from "@/lib/auth/session-config";
import { verifySessionToken } from "@/lib/auth/session";
import type { UserRole } from "@/lib/types";

// Role from the signed session cookie for server pages. Returns null when there is no valid session,
// so callers must treat null as "no finance access".
export async function resolvePageSessionRole(): Promise<UserRole | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (!token) {
    return null;
  }

  try {
    const session = await verifySessionToken(token);
    return session?.role || null;
  } catch (error) {
    if (error instanceof AuthConfigurationError) {
      return null;
    }
    throw error;
  }
}
