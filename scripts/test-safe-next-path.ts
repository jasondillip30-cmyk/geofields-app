// Open redirect after sign-in (Sentinel security-checklist audit, Batch B #1, live in prod): ?next= only ever yields
// a same-origin relative path. No database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { safeNextPath } from "../src/lib/auth/safe-next-path";

const refused = [
  "/..//evil.example", "/../..//evil.example", "/.%2e//evil.example", "/./..//evil.example/x", "//evil.example", "///evil.example",
  "/\\evil.example", "/\\/evil.example", "\\\\evil.example", "/%2F%2Fevil.example", "/%2f%2fevil.example", "/%5C%5Cevil.example",
  "/%5cevil.example", "/%252F%252Fevil.example", "/%25252F%25252Fevil.example", "/%09/evil.example", "/%00", "/\t/evil.example",
  "/\n/evil.example", "/\r//evil.example", "/\u0000x", "/\u007f", "https://evil.example", "http:/evil.example", "javascript:alert(1)",
  "data:text/html,x", "evil.example", " /projects", "", "/login", "/login/", "/LOGIN", "/login.", "/unauthorized", "/api/auth/session",
  "/API/x", "/invite/abc123", "/join/abc123", "/Invite/abc", "/reset-password", "/reset-password?token=abc", "/reset-password/abc",
  "/projects?token=abc", "/x?a=1&token=abc", "/" + "a".repeat(2050)
];
for (const value of refused) assert.equal(safeNextPath(value), null, JSON.stringify(value));
assert.equal(safeNextPath(null), null);
assert.equal(safeNextPath(undefined), null);
assert.equal(safeNextPath(42), null);

const allowed: Array<[string, string]> = [
  ["/", "/"], ["/projects", "/projects"], ["/projects?tab=costs&x=1", "/projects?tab=costs&x=1"], ["/projects#frag", "/projects"],
  ["/a/../projects", "/projects"], ["/employees/setup?employeeId=e1", "/employees/setup?employeeId=e1"], ["/login-help", "/login-help"],
  ["/invite", "/invite"], ["/join", "/join"]
];
for (const [value, expected] of allowed) assert.equal(safeNextPath(value), expected, value);
// With a real origin the result is still relative and same-origin.
assert.equal(safeNextPath("/projects", "https://app.example"), "/projects");
assert.equal(safeNextPath("/..//evil.example", "https://app.example"), null);

// Every page that follows ?next= uses the shared helper (no private copy left).
const login = readFileSync("src/app/login/page.tsx", "utf8");
assert.match(login, /from "@\/lib\/auth\/safe-next-path"/);
assert.doesNotMatch(login, /function sanitizeNextPath/);
// Multi-company: the server-chosen next (picker, 2FA setup, verification) goes through the helper too, and an invite or
// join link comes back only as the bare page (the token waits in the tab's sessionStorage, Sentinel S3).
// (Since F4 the logic lives in src/lib/auth/post-login.ts, which the login page calls.)
const postLogin = readFileSync("src/lib/auth/post-login.ts", "utf8");
assert.match(login, /postLoginTarget\(\{ requested: nextPath, serverNext: payload\?\.next/);
assert.match(postLogin, /safeNextPath\(input\.serverNext\)|safeNextPath\(serverNext\)/);
assert.match(postLogin, /\/\^\\\/\(invite\|join\)\$\//);
// Sentinel should-fix (defence in depth): every other page that follows a server-chosen `next` uses the helper too.
for (const file of ["src/app/invite/join-shared.tsx", "src/app/verify-email/verify-form.tsx", "src/app/verify-email/link/page.tsx", "src/app/verify-email/verify-shared.tsx", "src/app/signup/page.tsx", "src/app/reset-password/page.tsx", "src/app/choose-company/page.tsx", "src/app/account/security/page.tsx"]) {
  const src = readFileSync(file, "utf8");
  assert.doesNotMatch(src, /router\.(push|replace)\((next|payload\.next|r\.payload\.next)\)/, `${file}: raw next pushed`);
  assert.doesNotMatch(src, /router\.(push|replace)\(typeof (r\.)?payload\.next/, `${file}: raw next pushed`);
  assert.doesNotMatch(src, /onDone\(typeof payload\.next/, `${file}: raw next handed on`);
  assert.doesNotMatch(src, /onDone=\{\(next\) => router\.push\(next\)\}/, `${file}: SetPasswordForm next pushed raw`);
  assert.match(src, /safeNextPath\(|postLoginTarget\(|safeAuthPush\(/, `${file} uses the helper`);
}
assert.match(readFileSync("src/app/verify-email/verify-form.tsx", "utf8"), /router\.push\(safeAuthPush\(next\)\)/);
assert.match(readFileSync("src/app/verify-email/verify-shared.tsx", "utf8"), /onDone\(safeNextPath\(payload\.next\) \?\? loginPageFor\(pendingTokenPage\(\)\)\)/);
// Sentinel leftover: the join card's "Continue" (after "already a member") used a startsWith("/") check.
assert.doesNotMatch(readFileSync("src/app/invite/join-shared.tsx", "utf8"), /startsWith\(/, "join-shared: no hand-rolled path check");
assert.match(readFileSync("src/app/invite/join-shared.tsx", "utf8"), /safeNextPath\(next\) \?\? "\/"/);
console.log(`safe next path passed: ${refused.length} attack values refused, ${allowed.length} same-origin paths kept`);
