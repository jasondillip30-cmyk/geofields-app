// Login throttle extras (droppable with the throttle): a per-IP cap across accounts, and cleanup of expired rows.
// - IP key: 50 misses per 15 min from one address, across any codes and emails, lock the address (even for a
//   correct password); other addresses are unaffected; a successful sign-in does not reset it; when no client IP is
//   known the IP key is skipped (header-less requests must not share one key).
// - Cleanup: purgeExpiredLoginThrottle deletes expired rows in bounded batches and keeps live locks and recent
//   rows; reserveLoginAttempt runs it opportunistically; no cron.
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";

import { POST as login } from "../src/app/api/auth/login/route";
import { LOGIN_THROTTLE, LOGIN_THROTTLED_MESSAGE, loginThrottleKeys, purgeExpiredLoginThrottle, reserveLoginAttempt } from "../src/lib/db/login-throttle";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";

const LOCKED = { message: LOGIN_THROTTLED_MESSAGE };
const INVALID = { message: "Invalid company code, email or password." };

async function attempt(body: Record<string, unknown>, ip: string | null) {
  const res = await login(new Request("http://localhost/api/auth/login", {
    method: "POST", headers: { "content-type": "application/json", ...(ip ? { "x-forwarded-for": ip } : {}) }, body: JSON.stringify(body)
  }));
  assert.equal(res.headers.get("retry-after"), null);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}
const miss = (n: number, code = "geofields") => ({ companyCode: code, email: `stuff-${n}@example.invalid`, password: "x-password" });

async function main() {
  assertMcTestDatabaseUrl();
  assert.equal(LOGIN_THROTTLE.maxFailuresPerIp, 50);
  const base = new PrismaClient();
  try {
    assert.equal(await base.user.count(), 0, "start with an empty disposable database");
    const email = "extras.user@example.invalid";
    // The password belongs to the personal account (spec 3.1); the User row is the membership.
    const account = await base.account.create({ data: { email, firstName: "Extras", surname: "User", passwordHash: await hash("pw-extras", 10), emailVerifiedAt: new Date() } });
    await base.user.create({ data: { companyId: "cmp_geofields", email, fullName: "Extras", passwordHash: "legacy-not-a-login", role: "FIELD", accountId: account.id } });
    const good = { companyCode: "geofields", email, password: "pw-extras" };

    // 1. Per-IP cap: 50 misses on 50 different accounts / codes (so no pair or code+email key reaches its cap).
    const ipA = "203.0.113.77";
    for (let batch = 0; batch < 5; batch++) {
      const results = await Promise.all(Array.from({ length: 10 }, (_, i) => attempt(miss(batch * 10 + i, i % 2 ? "geofields" : "no-such-co"), ipA)));
      for (const r of results) assert.deepEqual(r, { status: 401, body: INVALID });
    }
    assert.deepEqual(await attempt(miss(1000), ipA), { status: 429, body: LOCKED }, "51st attempt from the address is locked");
    assert.deepEqual(await attempt(good, ipA), { status: 429, body: LOCKED }, "even the correct password, from the locked address");
    assert.equal((await attempt(good, "203.0.113.78")).status, 200, "another address is unaffected");
    assert.equal((await attempt(miss(2000), "203.0.113.79")).status, 401);

    // 2. Success does not reset the IP count.
    const ipB = "203.0.113.90";
    for (let i = 0; i < 6; i++) assert.equal((await attempt(miss(3000 + i), ipB)).status, 401);
    const ipKeyB = loginThrottleKeys({ companyCode: "x", email: "x@example.invalid", ip: ipB }).ip!;
    assert.equal((await base.loginThrottle.findUniqueOrThrow({ where: { keyHash: ipKeyB } })).failures, 6);
    assert.equal((await attempt(good, ipB)).status, 200);
    assert.equal((await base.loginThrottle.findUniqueOrThrow({ where: { keyHash: ipKeyB } })).failures, 6, "a correct sign-in leaves the IP count alone");

    // 3. No client IP known: the IP key is skipped (55 misses with no address header never lock anyone).
    assert.equal(loginThrottleKeys({ companyCode: "a", email: "b@example.invalid", ip: "unknown" }).ip, null);
    const before = await base.loginThrottle.count({ where: { keyHash: { startsWith: "i:" } } });
    for (let batch = 0; batch < 5; batch++) {
      const results = await Promise.all(Array.from({ length: 11 }, (_, i) => attempt(miss(4000 + batch * 11 + i), null)));
      for (const r of results) assert.equal(r.status, 401);
    }
    assert.equal(await base.loginThrottle.count({ where: { keyHash: { startsWith: "i:" } } }), before, "no IP row for header-less requests");
    assert.equal((await attempt(good, null)).status, 200, "and nobody is locked out by them");

    // 4. Cleanup: bounded, keeps live locks and recent rows.
    await base.loginThrottle.deleteMany();
    const ago = (min: number) => new Date(Date.now() - min * 60_000);
    const row = (keyHash: string, updatedMinAgo: number, lockedMinFromNow: number | null) => ({
      keyHash, failures: 3, windowStart: ago(updatedMinAgo), updatedAt: ago(updatedMinAgo), lockedUntil: lockedMinFromNow === null ? null : new Date(Date.now() + lockedMinFromNow * 60_000)
    });
    await base.loginThrottle.createMany({ data: [
      ...[1, 2, 3, 4, 5].map((n) => row(`p:old-${n}`, 60 + n, null)),
      row("p:old-lock-expired", 90, -50),
      row("p:live-lock", 20, 5),     // last touched 20 min ago, but a lock still runs: kept
      row("p:fresh", 2, null),       // inside the window: kept
      row("p:edge", 10, null)        // 10 min < window: kept
    ] });
    assert.equal(await purgeExpiredLoginThrottle(3), 3, "bounded: at most `limit` rows per run");
    assert.equal(await base.loginThrottle.count(), 6);
    assert.equal(await purgeExpiredLoginThrottle(), 3, "the rest of the expired rows go on the next run");
    assert.deepEqual((await base.loginThrottle.findMany({ select: { keyHash: true }, orderBy: { keyHash: "asc" } })).map((r) => r.keyHash), ["p:edge", "p:fresh", "p:live-lock"]);
    assert.equal(await purgeExpiredLoginThrottle(), 0);

    // 5. Opportunistic: a failure write purges when the dice say so, and not otherwise.
    await base.loginThrottle.create({ data: row("p:old-again", 120, null) });
    const keys = loginThrottleKeys({ companyCode: "geofields", email: "dice@example.invalid", ip: "203.0.113.120" });
    assert.equal(await reserveLoginAttempt(keys, () => 0.99), true);
    assert.equal(await base.loginThrottle.count({ where: { keyHash: "p:old-again" } }), 1, "no purge on most writes");
    assert.equal(await reserveLoginAttempt(keys, () => 0), true);
    assert.equal(await base.loginThrottle.count({ where: { keyHash: "p:old-again" } }), 0, "purge on a lucky write");
    assert.equal((await base.loginThrottle.findUniqueOrThrow({ where: { keyHash: keys.pair } })).failures, 2, "the attempts themselves are still counted");

    console.log("login throttle extras passed: per-IP cap 50 across accounts (locks even a correct password, success does not reset, skipped without an IP); expired rows purged in bounded batches, keeping live locks and recent rows");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
