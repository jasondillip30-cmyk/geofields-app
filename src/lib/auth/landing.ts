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
  // Scout F-RA6: Office lands on the dashboard "/" whatever the workspace-launch flag says (the globe stays one tap away under More).
  if (role === "OFFICE") {
    return "/";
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
