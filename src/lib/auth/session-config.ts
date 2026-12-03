export const SESSION_COOKIE_NAME = "gf_session";
// Spec multi-company 3.2 / Sentinel P2 F5: 8 hours (was 12). The role is re-read from the database on every
// request; the token only bounds how long a stolen cookie stays usable.
export const SESSION_TTL_SECONDS = 60 * 60 * 8;

