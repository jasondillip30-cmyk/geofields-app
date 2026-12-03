// Cross-site request check (Sentinel N6, defence in depth on top of SameSite=Lax cookies): a state-changing request
// to the membership, invite, join-link and password-reset routes must come from this site. A browser always sends
// Sec-Fetch-Site and/or Origin on such requests; a request with neither (curl, server-to-server, tests) is not a
// browser CSRF and is let through. Runs in middleware (edge-safe: headers only).
const MUTATING = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const GUARDED = [
  /^\/api\/members(\/|$)/,
  /^\/api\/join-links(\/|$)/,
  /^\/api\/invites(\/|$)/,
  /^\/api\/join\/accept$/,
  /^\/api\/employees(\/|$)/,
  /^\/api\/auth\/password-reset\/(request|confirm)$/
];

export const CROSS_SITE_MESSAGE = "This request was refused because it did not come from this site.";

export function isOriginGuardedPath(pathname: string) {
  return GUARDED.some((pattern) => pattern.test(pathname));
}

/** true = allowed. `host` is the public host the request was addressed to (x-forwarded-host or host). */
export function sameSiteRequest(input: { method: string; pathname: string; host: string | null; origin: string | null; secFetchSite: string | null }) {
  if (!MUTATING.has(input.method.toUpperCase()) || !isOriginGuardedPath(input.pathname)) return true;
  const site = input.secFetchSite?.toLowerCase() ?? null;
  if (site && site !== "same-origin" && site !== "none") return false;
  if (input.origin) {
    if (input.origin === "null") return false;
    let originHost: string;
    try {
      originHost = new URL(input.origin).host.toLowerCase();
    } catch {
      return false;
    }
    if (!input.host || originHost !== input.host.toLowerCase()) return false;
  }
  return true;
}
