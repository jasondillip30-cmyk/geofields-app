import { TWO_FACTOR_ENROLLMENT_PAGE } from "@/lib/auth/session-config";

// Scout P2 F5: a page request with a session cookie that the database no longer accepts (stale sessionVersion,
// another company's id, deleted or inactive user, inactive company) must go to /login like a missing cookie does,
// not render an empty app shell. The Edge middleware only checks the signature; the root layout already resolves
// the session against the database, and uses this decision.

/**
 * Where the layout sends the request, or null to render. `protectedPath` is the middleware's PROTECTED_PAGE_HEADER.
 * `enrollmentOnly` (spec 3.1): an Admin or Manager password session without an authenticator may open only the
 * 2FA setup page; every other protected page goes there.
 */
export function layoutSessionRedirect(input: { hasToken: boolean; active: boolean; protectedPath: string | null; enrollmentOnly?: boolean }): string | null {
  if (!input.hasToken || input.active) return null; // no cookie: the middleware already handled it
  const path = input.protectedPath;
  if (!path || !path.startsWith("/") || path.startsWith("//")) return null; // public page (e.g. /login): no loop
  if (input.enrollmentOnly) {
    const pathname = path.split(/[?#]/)[0];
    return pathname === TWO_FACTOR_ENROLLMENT_PAGE ? null : TWO_FACTOR_ENROLLMENT_PAGE;
  }
  return "/login?next=" + encodeURIComponent(path);
}
