/**
 * Sentinel should-fix 7 (finding 10): in production builds the cookie is `__Host-gf_session` (browser-enforced:
 * Secure, Path=/, no Domain, so a sibling subdomain cannot set or shadow it). Local http dev keeps `gf_session`
 * (a `__Host-` cookie needs Secure, which plain http://localhost cannot set in every browser).
 */
export const SESSION_COOKIE_NAME = process.env.NODE_ENV === "production" ? "__Host-gf_session" : "gf_session";
// Spec multi-company 3.2 / Sentinel P2 F5: 8 hours (was 12). The role is re-read from the database on every
// request; the token only bounds how long a stolen cookie stays usable.
export const SESSION_TTL_SECONDS = 60 * 60 * 8;

/**
 * Token kinds (spec 3.2). `session` (a company) and `account` (signed in, no company) are cookies; `2fa` is a login
 * challenge and never a cookie.
 */
export const SESSION_TOKEN_TYP = "session";
export const ACCOUNT_TOKEN_TYP = "account";
export const TWO_FACTOR_CHALLENGE_TYP = "2fa";
/** The login challenge lives 5 minutes (spec 3.1 step 2). */
export const TWO_FACTOR_CHALLENGE_TTL_SECONDS = 5 * 60;

/** Where an Admin or Manager without an authenticator is sent (enrollment-only session, spec 3.1). */
export const TWO_FACTOR_ENROLLMENT_PAGE = "/account/security";
/** 403 code for tenant routes while the session is enrollment-only. */
export const TWO_FACTOR_ENROLLMENT_REQUIRED = "2FA_ENROLLMENT_REQUIRED";

/**
 * Set by the middleware (and only by it: any client-sent copy is removed) on page requests that need a session; the
 * value is the requested path + query. The root layout re-checks the session against the database and redirects a
 * stale or wrong-company token to /login (Scout P2 F5), which the Edge middleware cannot do.
 */
export const PROTECTED_PAGE_HEADER = "x-gf-protected-page";

/** Signed in without a company: the picker, or "ask your Admin for an invite" when there is no membership. */
export const CHOOSE_COMPANY_PAGE = "/choose-company";
/** Where an account without a verified email and without a usable membership is sent (spec 3.1). */
export const VERIFY_EMAIL_PAGE = "/verify-email";
/** 403 code for account routes that need a verified email (joining a company, spec 3.1). */
export const EMAIL_VERIFICATION_REQUIRED = "EMAIL_VERIFICATION_REQUIRED";

/** Spec 3.1: the short-lived step token after a verification that cleared the password (set a new one next). */
export const VERIFY_STEP_TYP = "verify";
export const VERIFY_STEP_TTL_SECONDS = 10 * 60;
export const VERIFY_STEP_COOKIE = "gf_setpw";
