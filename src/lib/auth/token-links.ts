// Links that carry a secret token (Sentinel S3): the token rides in the URL fragment (`#token=`), which browsers
// never send to the server, so it stays out of request logs, edge logs and Referer headers. The page reads it,
// keeps it in this tab's sessionStorage (so a sign-in detour through /login?next=/invite still finds it), and
// replaces the address with the tokenless page path, so it is not left in the address bar or history either.
export type TokenLinkKind = "invite" | "join" | "reset";

export const TOKEN_LINK_PAGES: Record<TokenLinkKind, string> = { invite: "/invite", join: "/join", reset: "/reset-password" };

/** Server side: the path that goes in the email or the "shown once" box. */
export function tokenLinkPath(kind: TokenLinkKind, token: string) {
  return `${TOKEN_LINK_PAGES[kind]}#token=${token}`;
}

/** The token out of a link path built by tokenLinkPath (tests, and the legacy /invite/<token> shape). */
export function tokenFromLinkPath(path: string) {
  const hash = path.indexOf("#token=");
  if (hash >= 0) return path.slice(hash + "#token=".length);
  return path.split("?")[0].split("/").pop() ?? "";
}

const storageKey = (kind: TokenLinkKind) => `gf.pending-token.${kind}`;

/**
 * Browser only (call from an effect). Takes the token from the fragment (or, for links made before this change,
 * from `legacy`: the old path segment or `?token=`), stores it for this tab and strips the URL to the bare page
 * path. Returns the token for this page, or "" when there is none.
 */
export function takeTokenFromLocation(kind: TokenLinkKind, legacy?: string | null): string {
  const fromHash = new URLSearchParams(window.location.hash.slice(1)).get("token");
  const fromQuery = new URLSearchParams(window.location.search).get("token");
  const token = fromHash || legacy || fromQuery || null;
  try {
    if (token) window.sessionStorage.setItem(storageKey(kind), token);
  } catch {
    // storage blocked: the token still works for this page view
  }
  const page = TOKEN_LINK_PAGES[kind];
  // The token this page will use: the one in the link, else the one kept for this tab (the person came back from a
  // sign-in or signup detour).
  let effective = token;
  if (!effective) {
    try {
      effective = window.sessionStorage.getItem(storageKey(kind));
    } catch {
      effective = null;
    }
  }
  if (window.location.pathname !== page || window.location.search || window.location.hash) window.history.replaceState(scrubbedHistoryState(effective), "", page);
  // Block 7 (Scout F11): coming back to the bare page by client navigation (signup, verify, then /invite or /join) the
  // address is already clean, but the router's copy of the entry can still carry the token it first saw. Same scrub.
  else if (effective && historyHolds(effective)) window.history.replaceState(scrubbedHistoryState(effective), "", page);
  return effective ?? "";
}

function historyHolds(token: string) {
  try {
    return JSON.stringify(window.history.state ?? null).includes(token);
  } catch {
    return false;
  }
}

/**
 * Scout block-4 F7: the Next router keeps the address it was loaded with (token included) in its own copy of the
 * history entry (`history.state.__PRIVATE_NEXTJS_INTERNALS_TREE`). Replacing the entry with `null` only clears it
 * when the router has not started watching history yet (the invite and join pages); on /reset-password (behind a
 * Suspense boundary) the router copies its tree back. So when the router owns the entry, keep its state (marked
 * `__NA`, which the router passes straight through) with every token-bearing string cleaned; otherwise `null`.
 */
export function scrubbedHistoryState(token: string | null): unknown {
  const state: unknown = window.history.state;
  if (!state || typeof state !== "object" || !(state as { __NA?: unknown }).__NA) return null;
  if (!token) return state;
  const clean = (value: unknown): unknown => {
    if (typeof value === "string") return value.includes(token) ? value.split(token).join("") : value;
    if (Array.isArray(value)) return value.map(clean);
    if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clean(v)]));
    return value;
  };
  return clean(state);
}

/** Forget the stored token once it has been used (or definitely failed). */
export function forgetStoredToken(kind: TokenLinkKind) {
  try {
    window.sessionStorage.removeItem(storageKey(kind));
  } catch {
    // nothing stored
  }
}

/**
 * Wave 1 (R2): the invite or join token waiting in this tab, for /signup to send in its POST body. Browser only. It is read
 * from this tab's sessionStorage (put there by the invite or join page); it never goes in a URL.
 */
export function pendingSignupToken(): { kind: "invite" | "join"; token: string } | null {
  try {
    for (const kind of ["invite", "join"] as const) {
      const token = window.sessionStorage.getItem(storageKey(kind));
      if (token) return { kind, token };
    }
  } catch {
    // storage blocked
  }
  return null;
}

/**
 * Scout block-4 F4: the invite or join page whose token is still waiting in this tab (the person left it to sign in
 * or sign up), or null. Browser only; never returns the token itself.
 */
export function pendingTokenPage(): string | null {
  try {
    for (const kind of ["invite", "join"] as const) {
      if (window.sessionStorage.getItem(storageKey(kind))) return TOKEN_LINK_PAGES[kind];
    }
  } catch {
    // storage blocked
  }
  return null;
}
