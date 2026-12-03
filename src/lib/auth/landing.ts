import type { UserRole } from "@/lib/types";
import { isWorkspaceLaunchEnabled } from "@/lib/feature-flags";
import { canAccess } from "@/lib/auth/permissions";
import { getPermissionForPath } from "@/lib/auth/route-permissions";
import { buildWorkshopScopedHref } from "@/lib/auth/workspace-launch-access";

export function getDefaultRouteForRole(role: UserRole) {
  if (role === "MECHANIC") {
    return buildWorkshopScopedHref("/maintenance");
  }
  if (isWorkspaceLaunchEnabled()) {
    return "/workspace-launch";
  }
  if (role === "STAFF") {
    return "/inventory";
  }
  if (role === "FIELD") {
    return "/breakdowns";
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
