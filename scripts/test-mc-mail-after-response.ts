// Frankie should-fix (launch-integrated, on 484add0): a slow or timed-out Resend call must not show which addresses
// get mail. verify-email/resend, the signup join branch, and the other signup sends (new / unverified verify_email, and
// signup_existing) go out after the response via runAfterResponse, the same way password reset already does. The 202
// status and body stay the same. Local disposable Postgres only (test-mc-*); nothing is sent.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";

import { settleAfterResponseForTests } from "../src/lib/after-response";
import { POST as signup } from "../src/app/api/auth/signup/route";
import { POST as resend } from "../src/app/api/auth/verify-email/resend/route";
import { setAccountMailerForTests, type AccountMail } from "../src/lib/auth/accounts/mailer";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { signupToken } from "./lib/signup-token-fixture";

async function main() {
  process.exitCode = 1; // cleared only by the last line
  assertMcTestDatabaseUrl();

  // The send sites (not the invite path, which still reports emailSent on the response) schedule mail after the response.
  const verifySrc = readFileSync("src/lib/auth/accounts/email-verification.ts", "utf8");
  const accountsSrc = readFileSync("src/lib/auth/accounts/accounts.ts", "utf8");
  assert.match(verifySrc, /runAfterResponse\([\s\S]*sendAccountMailQuietly\(\{ kind: "verify_email"/);
  assert.match(accountsSrc, /runAfterResponse\([\s\S]*sendAccountMailQuietly\(\{ kind: "signup_existing"/);
  assert.doesNotMatch(readFileSync("src/lib/invites.ts", "utf8"), /runAfterResponse/);

  const base = new PrismaClient();
  try {
    const tok = await signupToken(base);
    const pw = "long enough password 1";
    const passwordHash = await hash(pw, 4);
    const unverified = "unverified-after@example.invalid";
    const verified = "verified-after@example.invalid";
    const nobody = "nobody-after@example.invalid";
    await base.account.create({ data: { email: unverified, firstName: "Un", surname: "Verified", passwordHash } });
    await base.account.create({ data: { email: verified, firstName: "Ver", surname: "Ified", passwordHash, emailVerifiedAt: new Date() } });

    const sent: AccountMail[] = [];
    setAccountMailerForTests({
      async send(m) {
        await new Promise((r) => setTimeout(r, 400));
        sent.push(m);
      }
    });

    let ip = 0;
    const call = async (handler: (r: Request) => Promise<Response>, path: string, body: unknown, email: string) => {
      const t = performance.now();
      const res = await handler(new Request("http://localhost" + path, {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${++ip % 250}` },
        body: JSON.stringify(body)
      }));
      const ms = performance.now() - t;
      const raw = await res.text();
      return { ms, status: res.status, body: raw.split(encodeURIComponent(email)).join("<E>").split(email).join("<E>") };
    };

    // Warm the route so the first timed call is not the JIT cost.
    await call(resend, "/api/auth/verify-email/resend", { email: "warmup-after@example.invalid" }, "warmup-after@example.invalid");
    await settleAfterResponseForTests();
    sent.length = 0;

    const r = [] as Array<{ ms: number; status: number; body: string }>;
    for (const email of [nobody, unverified, verified]) {
      r.push(await call(resend, "/api/auth/verify-email/resend", { email }, email));
    }
    assert.equal(r[0].status, 202, "resend answers 202");
    assert.deepEqual({ status: r[1].status, body: r[1].body }, { status: r[0].status, body: r[0].body }, "resend: unverified is byte-identical to unknown");
    assert.deepEqual({ status: r[2].status, body: r[2].body }, { status: r[0].status, body: r[0].body }, "resend: verified is byte-identical to unknown");
    for (const row of r) {
      assert.ok(row.ms < 300, `resend returned before the mailer finished (${row.ms.toFixed(0)} ms)`);
    }
    assert.equal(sent.length, 0, "resend: nothing delivered before the response");
    const tokens = await base.accountToken.count({ where: { email: unverified, kind: "VERIFY_EMAIL", revokedAt: null } });
    assert.ok(tokens >= 1, "resend: the unverified address still did its work (token row) before the response");
    await settleAfterResponseForTests();
    assert.deepEqual(sent.map((m) => `${m.kind}:${m.to}`), [`verify_email:${unverified}`], "resend: mail goes out after the response, to the unverified address only");

    await base.accountToken.updateMany({ where: { email: unverified }, data: { sentAt: new Date(Date.now() - 3_600_000 - 1000), revokedAt: new Date() } });
    sent.length = 0;

    const fresh = "fresh-after@example.invalid";
    const s = [] as Array<{ ms: number; status: number; body: string }>;
    for (const email of [fresh, unverified, verified]) {
      s.push(await call(signup, "/api/auth/signup", { firstName: "Si", surname: "Gn", email, password: pw, ...tok }, email));
    }
    assert.equal(s[0].status, 202, "signup answers 202");
    for (let i = 1; i < s.length; i++) {
      assert.deepEqual({ status: s[i].status, body: s[i].body }, { status: s[0].status, body: s[0].body }, `signup case ${i} is byte-identical to a new address`);
    }
    for (const row of s) {
      assert.ok(row.ms < 300, `signup returned before the mailer finished (${row.ms.toFixed(0)} ms)`);
    }
    assert.equal(sent.length, 0, "signup: nothing delivered before the response");
    assert.ok(await base.account.findUnique({ where: { email: fresh } }), "signup: the new account was still created before the response");
    await settleAfterResponseForTests();
    const kinds = sent.map((m) => `${m.kind}:${m.to}`).sort();
    assert.deepEqual(kinds, [`signup_existing:${verified}`, `verify_email:${fresh}`, `verify_email:${unverified}`].sort(), "signup: verify_email and signup_existing go out after the response");

    setAccountMailerForTests(null);
    process.exitCode = 0;
    process.stdout.write("mail after response: resend and signup return the same 202 before a slow mailer finishes; token/account work is already done; verify_email and signup_existing are sent afterwards.\n");
  } finally {
    setAccountMailerForTests(null);
    await settleAfterResponseForTests();
    await base.$disconnect();
  }
}

main().catch((error) => { process.stderr.write(String((error as Error)?.stack || error) + "\n"); process.exitCode = 1; });
