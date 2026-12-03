import type { UserRole } from "@/lib/types";

/** How the session was authenticated (spec 3.1/3.2). */
export type SessionAmr = "pwd" | "totp" | "google";

/**
 * A company session (spec multi-company.md 3.2, token `typ: "session"`). Every claim is a hint: the per-request
 * check (resolveActiveSession) re-reads the LoginSession row (`jti`), the account (`sv`), the membership (`msv`,
 * role, active state) and the company, and returns the database's values.
 */
export interface AuthSession {
  typ: "session";
  /** LoginSession.id. Logout, switching, removal and "log out everywhere" revoke the row. */
  jti: string;
  accountId: string;
  /** The membership (a `User` row) in `companyId`. */
  membershipId: string;
  /** Alias of `membershipId` for one release (spec 3.2), so the existing `session.userId` readers keep working. */
  userId: string;
  companyId: string;
  /** Account.sessionVersion at sign-in (password, 2FA, Google link, log out everywhere, disable). */
  sv: number;
  /** The membership's User.sessionVersion at sign-in (role, active state, removal, approval, company lock). */
  msv: number;
  amr: SessionAmr[];
  email: string;
  name: string;
  role: UserRole;
}
