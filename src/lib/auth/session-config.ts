export const SESSION_COOKIE_NAME = "gf_session";
// Spec multi-company 3.2 / Sentinel P2 F5: 8 hours (was 12). The role is re-read from the database on every
// request; the token only bounds how long a stolen cookie stays usable.
export const SESSION_TTL_SECONDS = 60 * 60 * 8;


/**
 * Set by the middleware (and only by it: any client-sent copy is removed) on page requests that need a session; the
 * value is the requested path + query. The root layout re-checks the session against the database and redirects a
 * stale or wrong-company token to /login (Scout P2 F5), which the Edge middleware cannot do.
 */
export const PROTECTED_PAGE_HEADER = "x-gf-protected-page";
