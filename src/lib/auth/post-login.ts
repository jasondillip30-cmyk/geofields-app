// Where the sign-in page goes after a successful login (Scout block-4 F4). Pure, so it is unit tested.
// 1. Authenticator setup (an Admin / Manager without one) always comes first.
// 2. An invite or join link the person came from (?next=/invite or /join, or one still waiting in this tab) wins
//    over the company picker / verification page: accepting it is the way in. Without this a new invitee landed
//    on /choose-company ("not a member of any company yet").
// 3. Otherwise the server's next step (picker, verification), then ?next= if the role may open it, then the
//    role's default page. Every path goes through safeNextPath (same-origin relative only).
import { getDefaultRouteForRole } from "@/lib/auth/landing";
import { canAccess } from "@/lib/auth/permissions";
import { getPermissionForPath } from "@/lib/auth/route-permissions";
import { safeNextPath } from "@/lib/auth/safe-next-path";
import type { UserRole } from "@/lib/types";

const JOIN_PAGES = /^\/(invite|join)$/;
export const AUTHENTICATOR_SETUP_PATH = "/account/security";

export function postLoginTarget(input: { requested: string | null; serverNext: unknown; role?: UserRole | null; pendingPage?: string | null }): string {
  const serverNext = safeNextPath(input.serverNext);
  const requested = safeNextPath(input.requested);
  const joinPage = requested && JOIN_PAGES.test(requested) ? requested : !requested && input.pendingPage && JOIN_PAGES.test(input.pendingPage) ? input.pendingPage : null;
  if (serverNext === AUTHENTICATOR_SETUP_PATH) return serverNext;
  if (joinPage) return joinPage;
  if (serverNext) return serverNext;
  const role = input.role ?? null;
  if (role && requested) {
    const permission = getPermissionForPath(requested);
    if (!permission || canAccess(role, permission)) return requested;
  }
  return role ? getDefaultRouteForRole(role) : "/";
}

/**
 * Scout block-5 F9: where someone goes when verification (or setting a new password after it) did NOT sign them in
 * (another device, an authenticator already enrolled, a session that could not be issued): the sign-in page, which
 * brings them back to the invite or join page whose token still waits in this tab.
 */
export function loginPageFor(pendingPage?: string | null): string {
  return pendingPage && JOIN_PAGES.test(pendingPage) ? `/login?next=${encodeURIComponent(pendingPage)}` : "/login";
}

/** A path the verify pages may push: the sign-in page (bare or with a join page to return to), else safeNextPath. */
export function safeAuthPush(path: unknown, fallback = "/"): string {
  if (typeof path === "string" && /^\/login(\?next=%2F(invite|join))?$/.test(path)) return path;
  return safeNextPath(path) ?? fallback;
}
