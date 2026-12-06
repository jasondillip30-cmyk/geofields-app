import type { UserRole } from "@/lib/types";
import { isWorkspaceLaunchEnabled } from "@/lib/feature-flags";
import { canAccess } from "@/lib/auth/permissions";
import { getPermissionForPath } from "@/lib/auth/route-permissions";
import { buildWorkshopScopedHref } from "@/lib/auth/workspace-launch-access";

export function getDefaultRouteForRole(role: UserRole) {
  if (role === "MECHANIC") {
    return buildWorkshopScopedHref("/maintenance");
  }
  // Redesign A section 7: Field lands on the project list (cards with "Log today's plod"), not the globe. The globe stays optional under More.
  if (role === "FIELD") {
    return "/projects";
  }
  // Office, Manager and Admin land on Approvals after sign-in (workshop scope so the page is not hidden).
  if (role === "OFFICE" || role === "MANAGER" || role === "ADMIN") {
    return buildWorkshopScopedHref("/approvals");
  }
  if (isWorkspaceLaunchEnabled()) {
    return "/workspace-launch";
  }
  if (role === "STAFF") {
    return "/inventory";
  }
  return "/";
}

export function getAllowedHomeHref(role: UserRole | undefined, fallback: "/login" | "/unauthorized" = "/login") {
  if (!role) return "/login";

  const href = getDefaultRouteForRole(role);
  const [pathname] = href.split("?");
  const permission = getPermissionForPath(pathname);
  return permission && canAccess(role, permission) ? href : fallback;
}
