// Membership rules of spec 3.3 (rule 2 and the STAFF exception), shared by employees, invites, join links and
// approvals. Pure functions; the routes enforce them server-side.
import { UserRole } from "@prisma/client";

import { SINGLE_COMPANY_ID } from "@/lib/db/company-context";

const ELEVATED: ReadonlySet<UserRole> = new Set<UserRole>(["ADMIN", "MANAGER"]);

export const isElevatedRole = (role: UserRole) => ELEVATED.has(role);

/** Parses a role name; null when it is not one. */
export function parseMemberRole(value: unknown): UserRole | null {
  if (typeof value !== "string") return null;
  const upper = value.trim().toUpperCase();
  return (Object.values(UserRole) as string[]).includes(upper) ? (upper as UserRole) : null;
}

/** STAFF exists only in company #1 (spec 3.3); new companies offer Admin, Manager, Office, Mechanic and Field. */
export function roleOfferedInCompany(role: UserRole, companyId: string) {
  return role !== "STAFF" || companyId === SINGLE_COMPANY_ID;
}

/**
 * Rule 2: only an ADMIN gives (invites as, promotes to, approves as) ADMIN or MANAGER; a MANAGER gives OFFICE,
 * MECHANIC, FIELD (and STAFF in company #1) only; other roles give nothing.
 */
export function canGrantRole(actorRole: UserRole, role: UserRole, companyId: string) {
  if (!roleOfferedInCompany(role, companyId)) return false;
  if (actorRole === "ADMIN") return true;
  if (actorRole === "MANAGER") return !isElevatedRole(role);
  return false;
}

/** Join links never carry ADMIN or MANAGER (DB CHECK too). */
export const joinLinkRoleAllowed = (role: UserRole, companyId: string) => !isElevatedRole(role) && roleOfferedInCompany(role, companyId);

/**
 * "A current member" (Sentinel S1): membership status ACTIVE and the active flag on. Every member picker, owner
 * check and count uses this, not `isActive` alone, so a PENDING or REMOVED row can never be picked even if a writer
 * ever left its isActive on. (A database CHECK for the same rule needs a migration: not in this change.)
 */
export const ACTIVE_MEMBER_WHERE = { status: "ACTIVE", isActive: true } as const;

export function isActiveMember<T extends { status?: string | null; isActive: boolean }>(member: T | null | undefined): member is T {
  return Boolean(member && member.isActive && member.status === "ACTIVE");
}
