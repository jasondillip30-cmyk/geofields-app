// Scout phase-2 F6: the throttle check and the count are one locked step, so parallel bursts get exactly `cap`
// attempts through and every other attempt gets the generic 429 (before: 40 parallel misses gave 33 x 401).
// Covers the pair key (5), the code+email key across IPs (20) and the IP key across accounts (50).
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";

import { POST as login } from "../src/app/api/auth/login/route";
import { LOGIN_THROTTLE, LOGIN_THROTTLED_MESSAGE, loginThrottleKeys } from "../src/lib/db/login-throttle";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";

async function attempt(body: Record<string, unknown>, ip: string) {
  const res = await login(new Request("http://localhost/api/auth/login", {
    method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body)
  }));
  const json = (await res.json()) as { message?: string };
  if (res.status === 429) assert.equal(json.message, LOGIN_THROTTLED_MESSAGE);
  return res.status;
}
const tally = (statuses: number[]) => statuses.reduce<Record<number, number>>((acc, s) => ({ ...acc, [s]: (acc[s] ?? 0) + 1 }), {});

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    assert.equal(await base.user.count(), 0, "start with an empty disposable database");
    const email = "race.user@example.invalid";
    // The password belongs to the personal account (spec 3.1); the User row is the membership.
    const account = await base.account.create({ data: { email, firstName: "Race", surname: "User", passwordHash: await hash("pw-race-ok", 10), emailVerifiedAt: new Date() } });
    await base.user.create({ data: { companyId: "cmp_geofields", email, fullName: "Race", passwordHash: "legacy-not-a-login", role: "FIELD", accountId: account.id } });
    const wrong = { companyCode: "geofields", email, password: "wrong-password" };

    // 1. Pair: 40 parallel misses, one code+email+IP.
    const pair = tally(await Promise.all(Array.from({ length: 40 }, () => attempt(wrong, "203.0.113.10"))));
    assert.deepEqual(pair, { 401: LOGIN_THROTTLE.maxFailuresPerPair, 429: 40 - LOGIN_THROTTLE.maxFailuresPerPair }, JSON.stringify(pair));
    const keys = loginThrottleKeys({ companyCode: "geofields", email, ip: "203.0.113.10" });
    const row = await base.loginThrottle.findUniqueOrThrow({ where: { keyHash: keys.pair } });
    assert.equal(row.failures, 5, "refused attempts are not counted");
    assert.ok(row.lockedUntil && row.lockedUntil > new Date(), "the key is locked");
    assert.equal(await attempt({ ...wrong, password: "pw-race-ok" }, "203.0.113.10"), 429, "locked: even the right password");
    await base.loginThrottle.deleteMany();

    // 2. Code+email across IPs: 40 parallel misses from 40 addresses (each address once).
    const spread = tally(await Promise.all(Array.from({ length: 40 }, (_, i) => attempt(wrong, `198.51.100.${i + 1}`))));
    assert.deepEqual(spread, { 401: LOGIN_THROTTLE.maxFailuresPerCodeEmail, 429: 40 - LOGIN_THROTTLE.maxFailuresPerCodeEmail }, JSON.stringify(spread));
    await base.loginThrottle.deleteMany();

    // 3. IP across accounts: 70 parallel misses, 70 different emails, one address.
    const stuffing = tally(await Promise.all(Array.from({ length: 70 }, (_, i) => attempt({ companyCode: "geofields", email: `s${i}@example.invalid`, password: "x-password" }, "192.0.2.50"))));
    assert.deepEqual(stuffing, { 401: LOGIN_THROTTLE.maxFailuresPerIp, 429: 70 - LOGIN_THROTTLE.maxFailuresPerIp }, JSON.stringify(stuffing));
    await base.loginThrottle.deleteMany();

    // 4. Correct sign-ins give their slot back: 10 correct logins in a row from one address all succeed, then 5
    //    misses are still allowed. (A slot is held while its password is checked, so at most `cap` attempts of one
    //    key are in flight at once, correct or not; that is the price of an exact cap.)
    for (let i = 0; i < 10; i++) assert.equal(await attempt({ ...wrong, password: "pw-race-ok" }, "203.0.113.20"), 200);
    const after = tally(await Promise.all(Array.from({ length: 8 }, () => attempt(wrong, "203.0.113.20"))));
    assert.deepEqual(after, { 401: 5, 429: 3 }, JSON.stringify(after));

    console.log("login throttle race passed: 40 parallel -> exactly 5 / 20 allowed (pair / code+email), 70 parallel -> exactly 50 (IP); refusals not counted; successes give their slot back");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
