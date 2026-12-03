// Signup send throttle (spec 3.1 `s:` keys; DROPPABLE-THROTTLE): at most 5 mails per address and 10 per client IP per
// hour. Over the cap the answer is the same 202 "Check your email" (same cookie, same bcrypt work) and nothing is
// created or sent. Header-less requests skip the IP key. Hour-window rows survive the 15-minute purge.
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";

import { POST as signup } from "../src/app/api/auth/signup/route";
import { setAccountMailerForTests, type AccountMail } from "../src/lib/auth/accounts/mailer";
import { purgeExpiredLoginThrottle, SEND_THROTTLE, sendThrottleKeys } from "../src/lib/db/login-throttle";
import { CHECK_EMAIL_MESSAGE } from "../src/lib/auth/signup-ticket";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { signupToken } from "./lib/signup-token-fixture";

async function main() {
  assertMcTestDatabaseUrl();
  assert.deepEqual([SEND_THROTTLE.maxPerEmail, SEND_THROTTLE.maxPerIp, SEND_THROTTLE.windowMs], [5, 10, 3_600_000]);
  const base = new PrismaClient();
  const mail: AccountMail[] = [];
  setAccountMailerForTests({ async send(m) { mail.push(m); } });
  let tok: Record<string, string> = {}; // Wave 1 (R2): a live join token
  const call = async (email: string, ip: string | null) => {
    const res = await signup(new Request("http://localhost/api/auth/signup", {
      method: "POST", headers: { "content-type": "application/json", ...(ip ? { "x-forwarded-for": ip } : {}) },
      body: JSON.stringify({ firstName: "Send", surname: "Throttle", email, password: "a long enough pass", ...tok })
    }));
    return { status: res.status, body: (await res.json()) as Record<string, unknown>, cookie: res.headers.get("set-cookie") || "" };
  };
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    tok = await signupToken(base);
    // 1. Per address: a verified owner gets at most 5 "someone tried to sign up" notes an hour, from any IPs.
    await base.account.create({ data: { email: "owner@example.invalid", firstName: "O", surname: "W", passwordHash: await hash("x-long-password", 4), emailVerifiedAt: new Date() } });
    for (let i = 0; i < 7; i++) {
      const r = await call("owner@example.invalid", `203.0.113.${i + 1}`);
      assert.equal(r.status, 202);
      assert.equal(r.body.message, CHECK_EMAIL_MESSAGE);
      assert.match(r.cookie, /gf_signup=/, "the cookie is set either way");
    }
    assert.equal(mail.filter((m) => m.to === "owner@example.invalid").length, 5, "5 notes, then nothing, same answer");

    // 2. Per IP: 10 new addresses from one IP create 10 accounts; the 11th creates nothing, same 202.
    for (let i = 0; i < 11; i++) assert.equal((await call(`new-${i}@example.invalid`, "198.51.100.9")).status, 202);
    assert.equal(await base.account.count({ where: { email: { startsWith: "new-" } } }), 10);
    assert.equal(await base.account.count({ where: { email: "new-10@example.invalid" } }), 0, "over the IP cap: not created");
    assert.equal((await call("new-10@example.invalid", "198.51.100.10")).status, 202);
    assert.equal(await base.account.count({ where: { email: "new-10@example.invalid" } }), 1, "another IP is unaffected");

    // 3. No IP known: the IP key is skipped (header-less requests do not share one key).
    assert.equal(sendThrottleKeys({ email: "a@example.invalid", ip: "unknown" }).ip, null);
    for (let i = 0; i < 12; i++) assert.equal((await call(`noip-${i}@example.invalid`, null)).status, 202);
    assert.equal(await base.account.count({ where: { email: { startsWith: "noip-" } } }), 12);

    // 4. Hour-window rows survive the 15-minute purge; rows idle for over an hour go.
    const keys = sendThrottleKeys({ email: "owner@example.invalid", ip: "203.0.113.1" });
    await base.loginThrottle.update({ where: { keyHash: keys.email }, data: { updatedAt: new Date(Date.now() - 30 * 60_000), lockedUntil: null } });
    await purgeExpiredLoginThrottle();
    assert.ok(await base.loginThrottle.findUnique({ where: { keyHash: keys.email } }), "30 min idle: kept (hour window)");
    await base.loginThrottle.update({ where: { keyHash: keys.email }, data: { updatedAt: new Date(Date.now() - 61 * 60_000) } });
    await purgeExpiredLoginThrottle();
    assert.equal(await base.loginThrottle.findUnique({ where: { keyHash: keys.email } }), null, "61 min idle: purged");

    // 5. Hashed keys only.
    const rows = JSON.stringify(await base.loginThrottle.findMany());
    for (const raw of ["owner@", "new-1", "198.51.100", "203.0.113"]) assert.ok(!rows.includes(raw), `no raw ${raw}`);
    console.log("signup send throttle passed: 5 per address and 10 per IP per hour; over the cap the same 202 and cookie, nothing created or sent; no IP -> IP key skipped; hour rows survive the 15-minute purge; hashed keys only");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
