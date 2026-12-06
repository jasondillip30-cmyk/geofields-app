// Frankie should-fix (launch-integrated, on 32d1786): verify-email/resend reserves the send-throttle slot on the
// typed email (normalised the same way sendThrottleKeys already does) plus IP before the 202, for every address
// including unknown ones. Only an under-cap request defers the lookup and token issue (runAfterResponse), matching
// password reset. Over- and under-cap requests return the identical 202. Local disposable Postgres only (test-mc-*);
// nothing is sent.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";

import { heldAfterResponseCountForTests, holdAfterResponseForTests, settleAfterResponseForTests } from "../src/lib/after-response";
import { POST as resend } from "../src/app/api/auth/verify-email/resend/route";
import { setAccountMailerForTests } from "../src/lib/auth/accounts/mailer";
import { SEND_THROTTLE } from "../src/lib/db/login-throttle";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";

async function main() {
  process.exitCode = 1;
  assertMcTestDatabaseUrl();
  assert.equal(SEND_THROTTLE.maxPerEmail, 5);

  const base = new PrismaClient();
  holdAfterResponseForTests(true);
  try {
    const passwordHash = await hash("long enough password 1", 4);
    const unverified = "unverified-slots@example.invalid";
    const verified = "verified-slots@example.invalid";
    const nobody = "nobody-slots@example.invalid";
    await base.account.create({ data: { email: unverified, firstName: "Un", surname: "Verified", passwordHash } });
    await base.account.create({ data: { email: verified, firstName: "Ver", surname: "Ified", passwordHash, emailVerifiedAt: new Date() } });
    setAccountMailerForTests({ async send() { /* hold defers the work; the mailer must not be what we measure */ } });

    const call = async (email: string, ip: string) => {
      const res = await resend(new Request("http://localhost/api/auth/verify-email/resend", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": ip },
        body: JSON.stringify({ email })
      }));
      return { status: res.status, body: await res.text() };
    };

    const bodies: string[] = [];
    // Each address type gets its own IP so the per-email cap (5) is what fills, not the per-IP cap (10).
    for (const [label, email, ip] of [
      ["unknown", nobody, "198.51.100.10"],
      ["unverified", unverified, "198.51.100.11"],
      ["verified", verified, "198.51.100.12"]
    ] as const) {
      const heldBefore = heldAfterResponseCountForTests();
      const under: Array<{ status: number; body: string }> = [];
      for (let i = 0; i < SEND_THROTTLE.maxPerEmail; i++) {
        const r = await call(email, ip);
        under.push(r);
        assert.equal(r.status, 202, `${label} under-cap #${i + 1}: 202`);
        assert.equal(heldAfterResponseCountForTests(), heldBefore + i + 1, `${label} under-cap #${i + 1}: queued deferred work`);
      }
      for (let i = 1; i < under.length; i++) assert.deepEqual(under[i], under[0], `${label}: under-cap bodies are byte-identical`);
      bodies.push(under[0].body);

      const over = await call(email, ip);
      assert.equal(over.status, 202, `${label} over-cap: 202`);
      assert.deepEqual(over, under[0], `${label}: over-cap status and body are byte-identical to under-cap`);
      assert.equal(heldAfterResponseCountForTests(), heldBefore + SEND_THROTTLE.maxPerEmail, `${label} over-cap: queued no deferred work`);
    }
    assert.equal(new Set(bodies).size, 1, "unknown, unverified and verified all return the same 202 body");

    const route = readFileSync("src/app/api/auth/verify-email/resend/route.ts", "utf8");
    const handle = route.slice(route.indexOf("async function handlePOST"));
    const before = handle.split("runAfterResponse")[0];
    assert.match(before, /reserveSendAttempt\(sendThrottleKeys\(\{ email/, "the slot is reserved on the typed email before runAfterResponse");
    assert.doesNotMatch(before, /readVerifier|resendEmailVerification|getAccountSummary/, "lookup and issue stay after the reserve");
    assert.match(handle, /if \(await reserveSendAttempt\(sendThrottleKeys\([\s\S]*?\)\) \{\s*runAfterResponse/);

    process.exitCode = 0;
    process.stdout.write("resend throttle slots: typed email + IP reserved before the 202; under-cap queues deferred work, over-cap does not; unknown, unverified and verified consume slots the same way and return one identical 202.\n");
  } finally {
    await settleAfterResponseForTests();
    holdAfterResponseForTests(false);
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => { process.stderr.write(String((error as Error)?.stack || error) + "\n"); process.exitCode = 1; });
