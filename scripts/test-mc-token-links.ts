// Sentinel S3: tokens stay out of server logs, Referer headers and browser history.
// - Reset, invite and join links carry the token in the URL fragment (`#token=`), which browsers never send to the
//   server: checked on the real mail / create responses.
// - The pages read the token in the browser, keep it for the tab (sessionStorage) and replace the address with the
//   bare page path; a sign-in detour uses ?next=/invite (never the token) and still finds it; the old
//   /invite/<token> shape is stripped the same way. Checked with a minimal window stand-in.
// - The accept / confirm exchange is a POST body, never a URL.
// Local disposable Postgres only, synthetic data; email stays stubbed.
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";

import { POST as resetRequest } from "../src/app/api/auth/password-reset/request/route";
import { POST as invite } from "../src/app/api/invites/route";
import { POST as createLink } from "../src/app/api/join-links/route";
import { settleAfterResponseForTests } from "../src/lib/after-response";
import { setAccountMailerForTests, type AccountMail } from "../src/lib/auth/accounts/mailer";
import { forgetStoredToken, takeTokenFromLocation, tokenFromLinkPath } from "../src/lib/auth/token-links";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** A minimal browser stand-in: location, history.replaceState and sessionStorage. */
function fakeWindow(url: string) {
  const store = new Map<string, string>();
  const history: string[] = [];
  const win = {
    location: new URL(url),
    history: { replaceState: (_s: unknown, _t: string, next: string) => { history.push(next); win.location = new URL(next, win.location.origin); } },
    sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) }
  };
  (globalThis as unknown as { window: typeof win }).window = win;
  return { win, history, store, go: (next: string) => { win.location = new URL(next, win.location.origin); } };
}

function checkBrowserSide() {
  const tok = "t".repeat(43);
  // New link: fragment -> stored -> URL is the bare page.
  const b = fakeWindow(`https://app.example/invite#token=${tok}`);
  assert.equal(takeTokenFromLocation("invite"), tok);
  assert.equal(b.win.location.href, "https://app.example/invite", "fragment stripped");
  assert.deepEqual(b.history, ["/invite"]);
  // Sign-in detour: /login?next=/invite, back on /invite without the fragment: the token is still there.
  b.go("/login?next=%2Finvite");
  b.go("/invite");
  assert.equal(takeTokenFromLocation("invite"), tok, "found again after the sign-in detour");
  assert.ok(![...b.history, b.win.location.href].some((u) => u.includes(tok)), "no address ever held the token after the first read");
  forgetStoredToken("invite");
  b.go("/invite");
  assert.equal(takeTokenFromLocation("invite"), "", "forgotten after use");
  // Kinds are separate.
  const j = fakeWindow(`https://app.example/join#token=${tok}`);
  assert.equal(takeTokenFromLocation("join"), tok);
  assert.equal(takeTokenFromLocation("invite"), "");
  assert.equal(j.win.location.pathname, "/invite");
  // Legacy path shape and legacy ?token= reset links are stripped too.
  const l = fakeWindow(`https://app.example/join/${tok}`);
  assert.equal(takeTokenFromLocation("join", tok), tok);
  assert.equal(l.win.location.href, "https://app.example/join");
  const r = fakeWindow(`https://app.example/reset-password?token=${tok}`);
  assert.equal(takeTokenFromLocation("reset"), tok);
  assert.equal(r.win.location.href, "https://app.example/reset-password");

  // The card: ?next= names the bare page; the token only goes out in a POST body.
  const card = fs.readFileSync("src/app/invite/join-shared.tsx", "utf8");
  assert.match(card, /const here = TOKEN_LINK_PAGES\[kind\];/);
  assert.match(card, /body: JSON\.stringify\(\{ token \}\)/);
  assert.ok(!/href=\{`[^`]*\$\{token\}/.test(card), "no link built with the token");
  for (const k of ["invite", "join"]) assert.ok(fs.existsSync(`src/app/${k}/page.tsx`), `bare /${k} page`);
}

async function main() {
  checkBrowserSide();
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  const mail: AccountMail[] = [];
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const admin = await fx.member(COMPANY_A, "admin", "ADMIN");
    const tAdmin = await fx.token(admin.id);
    setAccountMailerForTests({ async send(m) { mail.push(m); } });

    assert.equal((await fx.json(invite(fx.req("/api/invites", tAdmin, "POST", { email: "new@example.invalid", role: "FIELD" })))).status, 202);
    const inv = mail.find((m) => m.kind === "invite");
    assert.ok(inv && inv.kind === "invite");
    assert.match(inv.linkPath, /^\/invite#token=[A-Za-z0-9_-]{43}$/, "invite link: token in the fragment");
    assert.match(tokenFromLinkPath(inv.linkPath), SHAPE);

    const made = await fx.json(createLink(fx.req("/api/join-links", tAdmin, "POST", { role: "FIELD" })));
    assert.match(made.body!.data.path, /^\/join#token=[A-Za-z0-9_-]{43}$/, "join link: token in the fragment");

    await fx.account("reset@example.invalid");
    mail.length = 0;
    const res = await resetRequest(new Request("http://localhost/api/auth/password-reset/request", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "192.0.2.77" }, body: JSON.stringify({ email: "reset@example.invalid" }) }));
    assert.equal(res.status, 202);
    await settleAfterResponseForTests();
    const reset = mail.find((m) => m.kind === "password_reset");
    assert.ok(reset && reset.kind === "password_reset");
    assert.match(reset.linkPath, /^\/reset-password#token=[A-Za-z0-9_-]{43}$/, "reset link: token in the fragment");
    for (const path of [inv.linkPath, made.body!.data.path, reset.linkPath]) {
      const url = new URL(path, "https://app.example");
      assert.equal(url.search, "", "no query string");
      assert.ok(!url.pathname.includes(tokenFromLinkPath(path)), "the part sent to the server holds no token");
    }
    console.log("token links passed: reset, invite and join tokens in the fragment; pages store, strip and survive a sign-in detour; ?next= and history never hold the token");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
