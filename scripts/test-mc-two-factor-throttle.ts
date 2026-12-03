// Second-factor throttle (PERMANENT, src/lib/db/auth-throttle.ts, Sentinel must-fix 1; spec 3.1 `t:` / `ti:` plus 5 attempts per challenge):
// login step 2, enrol confirm, regenerate and disable share the per-account cap; same 429 message as the login
// throttle; a correct code clears the account keys; parallel bursts get exactly the cap; keys are hashes only.
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";

import { POST as confirmRoute } from "../src/app/api/account/2fa/confirm/route";
import { POST as disableRoute } from "../src/app/api/account/2fa/disable/route";
import { POST as enrollRoute } from "../src/app/api/account/2fa/enroll/route";
import { POST as regenerateRoute } from "../src/app/api/account/2fa/recovery-codes/route";
import { POST as secondFactor } from "../src/app/api/auth/2fa/route";
import { totpCode } from "../src/lib/auth/accounts/totp";
import { signTwoFactorChallenge, verifySessionToken } from "../src/lib/auth/session";
import { AUTH_THROTTLE, TOO_MANY_ATTEMPTS_MESSAGE, twoFactorThrottleKeys } from "../src/lib/db/auth-throttle";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { testSessionToken, testTotpSecret } from "./lib/mc-session";

const A = "cmp_geofields";
const tally = (statuses: number[]) => statuses.reduce<Record<number, number>>((acc, s) => ({ ...acc, [s]: (acc[s] ?? 0) + 1 }), {});

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const base = new PrismaClient();
  try {
    assert.equal(await base.user.count(), 0, "start with an empty disposable database");
    const admin = await base.user.create({ data: { companyId: A, email: "tft-admin@example.invalid", fullName: "TFT Admin", passwordHash: "synthetic-not-a-login", role: "ADMIN" } });
    const manager = await base.user.create({ data: { companyId: A, email: "tft-manager@example.invalid", fullName: "TFT Manager", passwordHash: "synthetic-not-a-login", role: "MANAGER" } });
    const adminToken = await testSessionToken(admin.id); // enrolled through the real routes
    const accountId = (await verifySessionToken(adminToken))!.accountId;
    const secret = testTotpSecret(accountId)!;
    assert.ok(secret, "enrolled by the harness");
    const rewind = () => base.account.update({ where: { id: accountId }, data: { totpLastStep: null } }); // next 30 s window
    const challenge = () => signTwoFactorChallenge({ accountId, membershipId: admin.id, challengeId: randomBytes(12).toString("hex") });
    const step2 = async (challengeToken: string, code: string, ip: string) => {
      const res = await secondFactor(new Request("http://localhost/api/auth/2fa", {
        method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify({ challenge: challengeToken, code })
      }));
      const body = (await res.json()) as { message?: string };
      if (res.status === 429) assert.equal(body.message, TOO_MANY_ATTEMPTS_MESSAGE, "one 429 message (spec 3.1)");
      return res.status;
    };
    const post = async (route: (r: NextRequest) => Promise<Response>, path: string, token: string, body: unknown, ip: string) => {
      const res = await route(new NextRequest("http://localhost" + path, {
        method: "POST", headers: { cookie: "gf_session=" + token, "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify(body)
      }));
      const json = (await res.json()) as { message?: string };
      if (res.status === 429) assert.equal(json.message, TOO_MANY_ATTEMPTS_MESSAGE);
      return res.status;
    };
    const keys = (ip: string, challengeId?: string) => twoFactorThrottleKeys({ accountId, ip, challengeId });

    // 1. t: per account across IPs: 5 wrong codes from 5 addresses, then even the right code is refused everywhere.
    for (let i = 1; i <= AUTH_THROTTLE.maxTwoFactorFailuresPerAccount; i++) assert.equal(await step2(await challenge(), "000000", `198.51.100.${i}`), 401);
    await rewind();
    assert.equal(await step2(await challenge(), totpCode(secret), "198.51.100.99"), 429, "locked account: right code refused");
    const t = await base.authThrottle.findUniqueOrThrow({ where: { keyHash: keys("x").account } });
    assert.ok(t.lockedUntil && t.lockedUntil > new Date(), "t: is locked");
    assert.equal(await post(regenerateRoute, "/api/account/2fa/recovery-codes", adminToken, { code: totpCode(secret) }, "198.51.100.99"), 429, "regenerate shares t:");
    assert.equal(await post(disableRoute, "/api/account/2fa/disable", adminToken, { code: totpCode(secret) }, "198.51.100.99"), 429, "disable shares t:");
    const rows = await base.authThrottle.findMany({ select: { keyHash: true } });
    assert.ok(rows.every((r) => /^(t|ti|tc|tu):[0-9a-f]{64}$/.test(r.keyHash) && !r.keyHash.includes(accountId)), "hashed keys only");
    await base.authThrottle.deleteMany();

    // 2. ti: per account + IP is counted and locks with t: on one address; unknown IP has no ti: key.
    const ip = "203.0.113.7";
    for (let i = 0; i < AUTH_THROTTLE.maxTwoFactorFailuresPerAccountIp; i++) assert.equal(await step2(await challenge(), "000000", ip), 401);
    assert.equal(await step2(await challenge(), "000000", ip), 429);
    const ti = await base.authThrottle.findUniqueOrThrow({ where: { keyHash: keys(ip).accountIp! } });
    assert.equal(ti.failures, 5, "refused attempts are not counted");
    assert.ok(ti.lockedUntil && ti.lockedUntil > new Date(), "ti: is locked");
    assert.equal(keys("unknown").accountIp, null, "no ti: key without a client IP");
    await base.authThrottle.deleteMany();

    // 3. A correct code clears t: and ti:.
    for (let i = 0; i < 3; i++) assert.equal(await step2(await challenge(), "000000", ip), 401);
    await rewind();
    assert.equal(await step2(await challenge(), totpCode(secret), ip), 200);
    assert.equal(await base.authThrottle.count({ where: { keyHash: { in: [keys(ip).account, keys(ip).accountIp!] } } }), 0, "cleared");

    // 4. tc: 5 attempts per challenge token, even when correct codes in between clear the account keys.
    const cid = randomBytes(12).toString("hex");
    const one = await signTwoFactorChallenge({ accountId, membershipId: admin.id, challengeId: cid });
    for (let i = 0; i < 4; i++) assert.equal(await step2(one, "000000", ip), 401);
    await rewind();
    assert.equal(await post(regenerateRoute, "/api/account/2fa/recovery-codes", (await testSessionToken(admin.id)), { code: totpCode(secret) }, ip), 200, "a right code elsewhere clears t:/ti:");
    assert.equal(await step2(one, "000000", ip), 401, "fifth attempt on the challenge");
    await rewind();
    assert.equal(await step2(one, totpCode(secret), ip), 429, "the challenge is spent after 5 attempts");
    assert.ok((await base.authThrottle.findUniqueOrThrow({ where: { keyHash: keys(ip, cid).challenge! } })).lockedUntil, "tc: locked");
    assert.equal(await step2(await challenge(), totpCode(secret), ip), 200, "a new challenge still works");
    await base.authThrottle.deleteMany();

    // 5. Enrol confirm is throttled on the same keys.
    const managerToken = await testSessionToken(manager.id, { enrol: false });
    const enrol = await (await enrollRoute(new NextRequest("http://localhost/api/account/2fa/enroll", {
      method: "POST", headers: { cookie: "gf_session=" + managerToken, "content-type": "application/json" }, body: "{}"
    }))).json() as { ticket: string; secret: string };
    for (let i = 0; i < 5; i++) assert.equal(await post(confirmRoute, "/api/account/2fa/confirm", managerToken, { ticket: enrol.ticket, code: "000000" }, ip), 400);
    assert.equal(await post(confirmRoute, "/api/account/2fa/confirm", managerToken, { ticket: enrol.ticket, code: totpCode(enrol.secret) }, ip), 429, "confirm locked");
    await base.authThrottle.deleteMany();
    assert.equal(await post(confirmRoute, "/api/account/2fa/confirm", managerToken, { ticket: enrol.ticket, code: totpCode(enrol.secret) }, ip), 200, "after the lock ends");

    // 6. Parallel burst: 30 wrong codes at once, fresh challenge and address each: exactly 5 get checked.
    const burst = tally(await Promise.all(Array.from({ length: 30 }, async (_, i) => step2(await challenge(), "000000", `192.0.2.${i + 1}`))));
    assert.deepEqual(burst, { 401: 5, 429: 25 }, JSON.stringify(burst));

    console.log("two-factor throttle passed: t: 5 per account across IPs (login step 2, confirm, regenerate, disable share it), ti: per account+IP, 5 attempts per challenge, right code clears t:/ti:, exact under a parallel burst, same 429 message, hashed keys only");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
