// Password reset (spec 3.1; section 10 block 2): POST /api/auth/password-reset/request answers one 202 for known,
// unknown and disabled addresses; mails a link (stub interface, nothing sent) whose token is stored only as a
// SHA-256 hash; 60 s gap and 5 per hour per account; a new request revokes the previous link. Confirm: password rules
// first (400 that says nothing about the token), then one generic 400 for unknown, reused, revoked, expired,
// malformed or disabled; success sets the password, verifies the email, bumps Account.sessionVersion, revokes every
// LoginSession and other open links, writes AccountEvent and a security notice, keeps 2FA. Local disposable PG only.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { compare, hash } from "bcryptjs";
import type { NextResponse } from "next/server";

import { POST as login } from "../src/app/api/auth/login/route";
import { POST as confirm } from "../src/app/api/auth/password-reset/confirm/route";
import { POST as request } from "../src/app/api/auth/password-reset/request/route";
import { settleAfterResponseForTests } from "../src/lib/after-response";
import { setAccountMailerForTests, type AccountMail } from "../src/lib/auth/accounts/mailer";
import { RESET_FAILURE_MESSAGE, RESET_REQUEST_MESSAGE, requestPasswordReset } from "../src/lib/auth/accounts/password-reset";
import { middleware } from "../src/middleware";
import { NextRequest } from "next/server";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
const OLD = "old-password-reset-1";
const NEW = "brand new password 22";

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  const mail: AccountMail[] = [];
  setAccountMailerForTests({ async send(m) { mail.push(m); } });
  let ip = 0;
  const post = async (route: (r: Request) => Promise<Response>, path: string, body: unknown) => {
    const res = await route(new Request("http://localhost" + path, {
      method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `203.0.113.${++ip % 250}` }, body: JSON.stringify(body)
    }));
    const out = { status: res.status, body: (await res.json()) as Record<string, unknown>, cookie: (res as NextResponse).cookies?.get("gf_session")?.value };
    await settleAfterResponseForTests(); // reset mail is sent after the response (Sentinel B2-03)
    return out;
  };
  const ask = (email: unknown) => post(request, "/api/auth/password-reset/request", { email });
  const set = (token: unknown, password: string) => post(confirm, "/api/auth/password-reset/confirm", { token, password });
  const tokenOf = (m: AccountMail | undefined) => {
    assert.ok(m && m.kind === "password_reset");
    return new URLSearchParams(new URL("http://x" + m.linkPath).hash.slice(1)).get("token")!;
  };
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const pw = await hash(OLD, 4);
    const acct = await base.account.create({ data: { email: "reset.me@example.invalid", firstName: "Re", surname: "Set", passwordHash: pw, emailVerifiedAt: null } });
    const off = await base.account.create({ data: { email: "disabled@example.invalid", firstName: "Dis", surname: "Abled", passwordHash: pw, emailVerifiedAt: new Date(), disabledAt: new Date() } });

    // 1. Request: malformed is a 400; known, unknown and disabled get the same 202; only the known one gets mail.
    assert.equal((await ask("not-an-email")).status, 400);
    for (const email of ["nobody@example.invalid", off.email, " RESET.me@Example.invalid "]) {
      const r = await ask(email);
      assert.equal(r.status, 202, email);
      assert.deepEqual(r.body, { message: RESET_REQUEST_MESSAGE }, email);
    }
    assert.equal(mail.length, 1);
    assert.equal(mail[0].to, acct.email);
    const t1 = tokenOf(mail[0]);
    assert.match(mail[0].kind === "password_reset" ? mail[0].linkPath : "", /^\/reset-password#token=[A-Za-z0-9_-]{43}$/);
    const rows = await base.accountToken.findMany({ where: { accountId: acct.id, kind: "PASSWORD_RESET" } });
    assert.equal(rows.length, 1);
    assert.equal(rows[0].linkTokenHash, sha256(t1));
    assert.equal(rows[0].codeHash, null);
    assert.ok(!JSON.stringify(rows).includes(t1), "no raw token stored");
    assert.ok(rows[0].expiresAt.getTime() - rows[0].sentAt.getTime() === 30 * 60 * 1000);

    // 2. Within 60 s: same 202, nothing new. A later request revokes the first link.
    assert.equal((await ask(acct.email)).status, 202);
    assert.equal(mail.length, 1, "60 s gap");
    const later = new Date(Date.now() + 61_000);
    assert.equal(await requestPasswordReset(acct.email, { now: later }), "sent");
    const t2 = tokenOf(mail[1]);
    assert.ok((await base.accountToken.findUniqueOrThrow({ where: { linkTokenHash: sha256(t1) } })).revokedAt, "previous link revoked");

    // 3. A signed-in session that the reset must end (login works with the old password; account is unverified, so
    //    it is an `account` session pointed at /verify-email).
    const s = await post(login, "/api/auth/login", { email: acct.email, password: OLD });
    assert.equal(s.status, 200);
    assert.ok(s.cookie);
    const svBefore = (await base.account.findUniqueOrThrow({ where: { id: acct.id } })).sessionVersion;
    assert.ok(await base.loginSession.count({ where: { accountId: acct.id, revokedAt: null } }) >= 1);

    // 4. Confirm: password rules first; bad tokens give one message.
    assert.deepEqual((await set(t2, "short")).status, 400);
    for (const bad of [t1, "x".repeat(43), "not a token", 42, null]) {
      const r = await set(bad, NEW);
      assert.equal(r.status, 400, String(bad).slice(0, 8));
      assert.deepEqual(r.body, { message: RESET_FAILURE_MESSAGE });
    }
    // Wave 1 (Sentinel block 8 should-fix): the account is unverified; a verification row live before the reset is dead after it.
    await base.accountToken.create({ data: { kind: "VERIFY_EMAIL", accountId: acct.id, email: acct.email, linkTokenHash: sha256("b8-live-verify-row"), codeHash: sha256("b8-code"), expiresAt: new Date(Date.now() + 600_000) } });
    assert.equal(await base.accountToken.count({ where: { accountId: acct.id, kind: "VERIFY_EMAIL", usedAt: null, revokedAt: null } }), 1);
    const ok = await set(t2, NEW);
    assert.equal(ok.status, 200);
    assert.equal(await base.accountToken.count({ where: { accountId: acct.id, kind: "VERIFY_EMAIL", usedAt: null, revokedAt: null } }), 0, "the reset revoked the live verification rows");
    assert.equal(ok.body.next, "/login");
    assert.equal(ok.cookie, undefined, "no session issued");
    const after = await base.account.findUniqueOrThrow({ where: { id: acct.id } });
    assert.ok(after.passwordHash && await compare(NEW, after.passwordHash));
    assert.ok(after.emailVerifiedAt, "the link proves the mailbox");
    assert.equal(after.sessionVersion, svBefore + 1);
    assert.equal(await base.loginSession.count({ where: { accountId: acct.id, revokedAt: null } }), 0, "every session ended");
    const res = await middleware(new NextRequest("http://localhost/choose-company", { headers: { cookie: "gf_session=" + s.cookie } }));
    assert.ok(res.status === 200 || res.status === 307, "edge gate is only a signature check; the DB check is in the routes");
    assert.ok(await base.accountEvent.findFirst({ where: { accountId: acct.id, type: "password_reset" } }));
    assert.equal(mail.at(-1)?.kind, "security_notice");

    // 5. Single use; old password gone, new one works.
    assert.deepEqual((await set(t2, "another long password")).body, { message: RESET_FAILURE_MESSAGE });
    assert.equal((await post(login, "/api/auth/login", { email: acct.email, password: OLD })).status, 401);
    assert.equal((await post(login, "/api/auth/login", { email: acct.email, password: NEW })).status, 200);

    // 6. Expired link and disabled account: same failure.
    const n = mail.length;
    assert.equal(await requestPasswordReset(acct.email, { now: new Date(Date.now() + 2 * 61_000) }), "sent");
    const t3 = tokenOf(mail[n]);
    await base.accountToken.update({ where: { linkTokenHash: sha256(t3) }, data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.deepEqual((await set(t3, NEW + "x")).body, { message: RESET_FAILURE_MESSAGE });
    await base.account.update({ where: { id: acct.id }, data: { disabledAt: new Date() } });
    assert.equal(await requestPasswordReset(acct.email, { now: new Date(Date.now() + 3 * 61_000) }), "no_account");

    // 7. Per-hour cap (5 per account).
    const many = await base.account.create({ data: { email: "many@example.invalid", firstName: "M", surname: "Any", passwordHash: pw, emailVerifiedAt: new Date() } });
    const t0 = Date.now() + 10 * 61_000;
    const outcomes = [];
    for (let i = 0; i < 6; i++) outcomes.push(await requestPasswordReset(many.email, { now: new Date(t0 + i * 61_000) }));
    assert.deepEqual(outcomes, ["sent", "sent", "sent", "sent", "sent", "too_many"]);
    assert.equal(await base.accountToken.count({ where: { accountId: many.id, usedAt: null, revokedAt: null } }), 1, "only the newest link is open");
    // 8. Sentinel B2-03: the request does not reveal the account. A slow mailer does not slow the known-address
    //    answer (everything runs after the response); a throwing mailer still gives the same 202 and body.
    const known = await base.account.create({ data: { email: "known@example.invalid", firstName: "K", surname: "N", passwordHash: pw, emailVerifiedAt: new Date() } });
    const sent: AccountMail[] = [];
    setAccountMailerForTests({ async send(m) { await new Promise((r) => setTimeout(r, 400)); sent.push(m); } });
    const timed = async (email: string) => {
      const t = performance.now();
      const res = await request(new Request("http://localhost/api/auth/password-reset/request", {
        method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${++ip % 250}` }, body: JSON.stringify({ email })
      }));
      return { ms: performance.now() - t, status: res.status, text: await res.text(), headers: [...res.headers.keys()].sort().join(",") };
    };
    await timed("warm-up@example.invalid");
    const kn = await timed(known.email);
    const un = await timed("never-registered@example.invalid");
    assert.deepEqual([kn.status, kn.text, kn.headers], [un.status, un.text, un.headers], "same status, body and header names");
    assert.ok(kn.ms < 300, `known-address answer did not wait for the mailer (${kn.ms.toFixed(0)} ms)`);
    assert.ok(Math.abs(kn.ms - un.ms) < 150, `known ${kn.ms.toFixed(0)} ms vs unknown ${un.ms.toFixed(0)} ms`);
    assert.equal(sent.length, 0, "nothing sent before the response");
    await settleAfterResponseForTests();
    assert.deepEqual(sent.map((m) => m.to), [known.email], "sent after the response, to the known address only");
    const errors: unknown[] = [];
    const origError = console.error;
    console.error = (...args: unknown[]) => { errors.push(args.join(" ")); };
    try {
      const known2 = await base.account.create({ data: { email: "known2@example.invalid", firstName: "K", surname: "Two", passwordHash: pw, emailVerifiedAt: new Date() } });
      setAccountMailerForTests({ async send(m) { throw new Error("provider down for " + m.to); } });
      const thrown = await timed(known2.email.toUpperCase());
      assert.deepEqual([thrown.status, thrown.text], [un.status, un.text], "throwing mailer: same 202 and body");
      await settleAfterResponseForTests();
      assert.equal(await requestPasswordReset(known.email, { now: new Date(Date.now() + 5 * 61_000) }), "send_failed", "provider error caught");
    } finally {
      console.error = origError;
    }
    assert.ok(errors.length >= 2 && errors.every((e) => !String(e).includes("@example.invalid") && !String(e).includes("token")), "errors logged without address or link");
    setAccountMailerForTests({ async send(m) { mail.push(m); } });

    console.log("password reset test passed: same 202, hashed single-use link, rules first, generic failure, sessions ended");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
