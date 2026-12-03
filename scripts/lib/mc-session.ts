// Session claims for a synthetic user in multi-company tests (kept in one place so tests follow the token format).
import type { AuthSession } from "../../src/lib/auth/session-types";

export function sessionClaimsFor(user: { id: string; fullName: string; email: string; role: AuthSession["role"]; companyId: string; sessionVersion: number }): AuthSession {
  return { userId: user.id, name: user.fullName, email: user.email, role: user.role, companyId: user.companyId, sv: user.sessionVersion };
}
