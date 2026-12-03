// Scout block-4 F4: after signing in (or verifying a new account) from an invite or join link, the person goes back
// to that page, not to the /choose-company dead end; authenticator setup still comes first. No database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { postLoginTarget } from "../src/lib/auth/post-login";
import { pendingTokenPage } from "../src/lib/auth/token-links";

// The sign-in detour: JoinCard sends /login?next=/invite (or /join).
assert.equal(postLoginTarget({ requested: "/invite", serverNext: "/choose-company" }), "/invite", "new invitee: back to the invite");
assert.equal(postLoginTarget({ requested: "/join", serverNext: "/verify-email" }), "/join");
assert.equal(postLoginTarget({ requested: "/invite", serverNext: "/account/security", role: "ADMIN" }), "/account/security", "2FA setup first");
// The token waiting in the tab also counts when there is no ?next= (sign-up, then verify, then land).
assert.equal(postLoginTarget({ requested: null, serverNext: "/choose-company", pendingPage: "/invite" }), "/invite");
assert.equal(postLoginTarget({ requested: "/projects", serverNext: null, role: "ADMIN", pendingPage: "/invite" }), "/projects", "an explicit next wins over a stale pending page");
assert.equal(postLoginTarget({ requested: null, serverNext: null, role: "FIELD", pendingPage: "/evil" }), postLoginTarget({ requested: null, serverNext: null, role: "FIELD" }));
// Old token-path shapes and off-site values are never followed.
assert.equal(postLoginTarget({ requested: "/invite/abc", serverNext: "/choose-company" }), "/choose-company");
assert.equal(postLoginTarget({ requested: "/..//evil.example", serverNext: "//evil.example", role: "FIELD" }).startsWith("//"), false);
assert.equal(postLoginTarget({ requested: null, serverNext: "https://evil.example" }), "/");
// Without a join page: the server's step, then a permitted ?next=, then the role's home.
assert.equal(postLoginTarget({ requested: "/projects", serverNext: "/choose-company" }), "/choose-company");
assert.equal(postLoginTarget({ requested: "/settings", serverNext: null, role: "FIELD" }) !== "/settings", true, "?next= the role may not open is ignored");
assert.equal(postLoginTarget({ requested: null, serverNext: null }), "/");

// pendingTokenPage reads only whether a token waits, never returns it.
const store = new Map<string, string>();
(globalThis as Record<string, unknown>).window = { sessionStorage: { getItem: (k: string) => store.get(k) ?? null } };
assert.equal(pendingTokenPage(), null);
store.set("gf.pending-token.join", "secret-token");
assert.equal(pendingTokenPage(), "/join");
store.set("gf.pending-token.invite", "secret-token");
assert.equal(pendingTokenPage(), "/invite");
store.set("gf.pending-token.reset", "x");
store.clear();
store.set("gf.pending-token.reset", "x");
assert.equal(pendingTokenPage(), null, "a reset token is not a join page");
delete (globalThis as Record<string, unknown>).window;

// Both landing points use it.
assert.match(readFileSync("src/app/login/page.tsx", "utf8"), /postLoginTarget\(\{ requested: nextPath, serverNext: payload\?\.next/);
assert.match(readFileSync("src/app/verify-email/verify-shared.tsx", "utf8"), /postLoginTarget\(\{ requested: null, serverNext: payload\.next/);
console.log("post-login target passed: invite/join detour returns to the link (sign-in and sign-up); 2FA setup first; only safe paths");
