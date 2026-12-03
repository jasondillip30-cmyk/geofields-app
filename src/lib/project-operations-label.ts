import { canAccess } from "@/lib/auth/permissions";
import type { UserRole } from "@/lib/types";

// The /spending area is labelled by what the role can do there: finance roles see money,
// everyone else (Field, Mechanic) sees drilling progress. Driven by the existing finance:view check.
export const PROJECT_OPERATIONS_NAV_LABEL = "Project Operations";

export function projectOperationsLabel(role: UserRole | null | undefined) {
  if (!role) return PROJECT_OPERATIONS_NAV_LABEL;
  return canAccess(role, "finance:view") ? "Project Money" : "Drilling Progress";
}

export function labelForRole(label: string, role: UserRole | null | undefined) {
  return label === PROJECT_OPERATIONS_NAV_LABEL ? projectOperationsLabel(role) : label;
}

export function pageTitleForRole(title: string, role: UserRole | null | undefined) {
  return title.startsWith(PROJECT_OPERATIONS_NAV_LABEL)
    ? `${projectOperationsLabel(role)}${title.slice(PROJECT_OPERATIONS_NAV_LABEL.length)}`
    : title;
}
