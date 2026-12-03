// Login throttle (M3 for multi-company; droppable commit). Keys: normalised company code + email + IP (5 misses)
// and code + email across IPs (20). Every miss counts the same: unknown company, malformed or missing code,
// unknown user, wrong password. Same 401 body, same 429 body, no Retry-After, a lock on a code that does not
// exist looks exactly like one that does. Success clears both keys; an expired window starts again at 1.
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";

import { POST as login } from "../src/app/api/auth/login/route";
import { LOGIN_THROTTLE, LOGIN_THROTTLED_MESSAGE, loginThrottleKeys } from "../src/lib/db/login-throttle";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";

const A = "cmp_geofields";
const B = "cmp_mc_b";
const INVALID = { message: "Invalid company code, email or password." };
const LOCKED = { message: LOGIN_THROTTLED_MESSAGE };

async function attempt(body: Record<string, unknown>, ip: string) {
  const res = await login(new Request("http://localhost/api/auth/login", {
    method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `${ip}, 10.0.0.1` }, body: JSON.stringify(body)
  }));
  assert.equal(res.headers.get("retry-after"), null, "no Retry-After that could differ by case");
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    assert.equal(await base.user.count(), 0, "start with an empty disposable database");
    await base.company.create({ data: { id: B, name: "MC Test B", code: "mc-test-b", status: "ACTIVE", blobPrefix: `c/${B}/` } });
    const email = "throttle.user@example.invalid";
    // One personal account (spec 3.1) with a membership in each company; the password is the account's.
    const account = await base.account.create({ data: { email, firstName: "Throttle", surname: "User", passwordHash: await hash("pw-throttle", 10), emailVerifiedAt: new Date() } });
    for (const companyId of [A, B]) {
      await base.user.create({ data: { companyId, email, fullName: "Throttle", passwordHash: "legacy-not-a-login", role: "FIELD", accountId: account.id } });
    }
    const good = { companyCode: "geofields", email, password: "pw-throttle" };
    const bad = { ...good, password: "wrong-password" };

    // 1. Five misses lock the pair; the right password is then refused too, with the generic 429.
    for (let i = 0; i < LOGIN_THROTTLE.maxFailuresPerPair; i++) assert.deepEqual(await attempt(bad, "203.0.113.1"), { status: 401, body: INVALID });
    assert.deepEqual(await attempt(good, "203.0.113.1"), { status: 429, body: LOCKED });
    // Code and email are normalised for the key ("  GeoFields " / upper-case email is the same key).
    assert.deepEqual(await attempt({ ...good, companyCode: "  GeoFields ", email: email.toUpperCase() }, "203.0.113.1"), { status: 429, body: LOCKED });
    // Another IP is a different pair: the right password works and clears its keys; the locked pair stays locked.
    assert.equal((await attempt(good, "203.0.113.2")).status, 200);
    assert.deepEqual(await attempt(good, "203.0.113.1"), { status: 429, body: LOCKED });
    // Company B, same email: another key.
    assert.equal((await attempt({ companyCode: "mc-test-b", email, password: "pw-throttle" }, "203.0.113.1")).status, 200);

    // 2. Every kind of miss counts the same and locks the same way.
    const kinds: Array<[string, Record<string, unknown>]> = [
      ["unknown company", { companyCode: "no-such-co", email, password: "x-password" }],
      ["malformed code", { companyCode: "x", email, password: "x-password" }],
      ["missing code", { email, password: "x-password" }],
      ["unknown user", { companyCode: "geofields", email: "nobody@example.invalid", password: "x-password" }],
      ["wrong password", { companyCode: "mc-test-b", email, password: "x-password" }]
    ];
    for (const [label, body] of kinds) {
      const ip = "198.51.100." + (kinds.findIndex(([l]) => l === label) + 10);
      for (let i = 0; i < 5; i++) assert.deepEqual(await attempt(body, ip), { status: 401, body: INVALID }, `${label} miss ${i + 1}`);
      assert.deepEqual(await attempt(body, ip), { status: 429, body: LOCKED }, `${label}: locked after 5, same answer`);
    }

    // 3. Code + email across IPs: 20 misses from 20 addresses lock it everywhere (a new IP too).
    const spread = { companyCode: "mc-test-b", email: "spread@example.invalid", password: "x-password" };
    for (let i = 0; i < LOGIN_THROTTLE.maxFailuresPerCodeEmail; i++) assert.equal((await attempt(spread, `192.0.2.${i + 1}`)).status, 401);
    assert.deepEqual(await attempt(spread, "192.0.2.200"), { status: 429, body: LOCKED });

    // 4. Success clears: 4 misses, a correct sign-in, then 4 more misses are still 401.
    const fresh = "203.0.113.50";
    for (let i = 0; i < 4; i++) assert.equal((await attempt(bad, fresh)).status, 401);
    assert.equal((await attempt(good, fresh)).status, 200);
    for (let i = 0; i < 4; i++) assert.equal((await attempt(bad, fresh)).status, 401, "count restarted after success");

    // 5. Window and lock expiry: an old window restarts at 1.
    const keys = loginThrottleKeys({ companyCode: "geofields", email, ip: "203.0.113.1" });
    await base.loginThrottle.updateMany({ where: { keyHash: { in: [keys.pair, keys.codeEmail] } }, data: { windowStart: new Date(Date.now() - 16 * 60_000), lockedUntil: new Date(Date.now() - 1000) } });
    assert.deepEqual(await attempt(bad, "203.0.113.1"), { status: 401, body: INVALID });
    assert.equal((await base.loginThrottle.findUniqueOrThrow({ where: { keyHash: keys.pair } })).failures, 1, "new window starts at 1");

    // 6. Concurrent misses are all counted (atomic upsert).
    const burst = { companyCode: "geofields", email: "burst@example.invalid", password: "x-password" };
    await Promise.all(Array.from({ length: 12 }, (_, i) => attempt(burst, `192.0.2.${100 + i}`)));
    const burstKeys = loginThrottleKeys({ companyCode: "geofields", email: "burst@example.invalid", ip: "-" });
    assert.equal((await base.loginThrottle.findUniqueOrThrow({ where: { keyHash: burstKeys.codeEmail } })).failures, 12);

    // 7. Stored keys only: no raw email, code or IP in the table.
    const rows = JSON.stringify(await base.loginThrottle.findMany());
    for (const raw of [email, "geofields", "mc-test-b", "203.0.113", "198.51.100", "no-such-co"]) assert.ok(!rows.includes(raw), `no raw ${raw}`);

    // 8. Timing: a miss on an unknown company, an unknown user and a wrong password cost about the same
    //    (users are seeded at the production bcrypt cost, 10, the same as the dummy hash).
    const median = async (body: Record<string, unknown>, prefix: string) => {
      const ms: number[] = [];
      for (let i = 0; i < 5; i++) { const t = performance.now(); await attempt(body, `${prefix}.${i}`); ms.push(performance.now() - t); }
      return ms.sort((x, y) => x - y)[2];
    };
    const t1 = await median({ companyCode: "no-such-co", email: "t1@example.invalid", password: "x-password" }, "10.1.0");
    const t2 = await median({ companyCode: "geofields", email: "t2@example.invalid", password: "x-password" }, "10.2.0");
    const t3 = await median({ companyCode: "geofields", email, password: "x-password" }, "10.3.0");
    for (const t of [t2, t3]) assert.ok(t > t1 * 0.5 && t < t1 * 2, `similar miss timing (${t1.toFixed(1)}, ${t2.toFixed(1)}, ${t3.toFixed(1)} ms)`);

    console.log("login throttle passed: code+email+IP (5) and code+email (20) caps; every miss counted alike; same 401/429 bodies, no Retry-After; success clears; windows expire; atomic under concurrency; hashed keys only");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
