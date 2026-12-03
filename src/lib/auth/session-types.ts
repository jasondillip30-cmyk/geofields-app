import type { UserRole } from "@/lib/types";

export interface AuthSession {
  userId: string;
  email: string;
  name: string;
  role: UserRole;
  /** Company chosen at login (multi-company spec 3.1). A hint: re-checked against the DB on every request. */
  companyId: string;
  /** User.sessionVersion at login; a bump (role change, deactivation, password change) ends the session. */
  sv: number;
}
