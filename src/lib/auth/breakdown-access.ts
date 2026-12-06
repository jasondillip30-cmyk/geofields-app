import type { UserRole } from "@/lib/types";

/** Who may close a breakdown. Opening (creating) a record is breakdowns:submit. Mechanic may open a record but cannot close one (Scout launch-scope: Mechanic close stays 403). Field, Admin and Staff keep the close rights they already had. */
export function canResolveBreakdown(role: UserRole | string | null | undefined): boolean {
  return role === "FIELD" || role === "ADMIN" || role === "STAFF";
}
