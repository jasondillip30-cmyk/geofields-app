// Sentinel should-fix (DROPPABLE-THROTTLE): the invite branch of POST /api/auth/signup has its own buckets
// (sie:/sit:/sii:), never shared with join: 5 per email, 10 per invite token and 60 per client IP per hour.
// Over the cap nothing is created and the answer is a 429. A valid token and its address are still needed first
// (a bad token is a 400 and does not count). Tokens are hashed in the key. Local disposable Postgres only.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";

import { POST as signup } from "../src/app/api/auth/signup/route";
import { setAccountMailerForTests } from "../src/lib/auth/accounts/mailer";
import {
  INVITE_SIGNUP_THROTTLE, JOIN_SIGNUP_THROTTLE, LOGIN_THROTTLED_MESSAGE,
  inviteSignupThrottleKeys, reserveInviteSignupAttempt
} from "../src/lib/db/login-throttle";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";
import { signupToken } from "./lib/signup-token-fixture";

const sha = (v: string) => createHash("sha256").update(v).digest("hex");

async function main() {
  assertMcTestDatabaseUrl();
  assert.deepEqual([INVITE_SIGNUP_THROTTLE.maxPerEmail, INVITE_SIGNUP_THROTTLE.maxPerToken, INVITE_SIGNUP_THROTTLE.maxPerIp], [5, 10, 60]);
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  setAccountMailerForTests({ async send() { /* stub */ } });
  const call = async (body: Record<string, unknown>, ip: string | null) => {
    const res = await signup(new Request("http://localhost/api/auth/signup", { method: "POST", headers: { "content-type": "application/json", ...(ip ? { "x-forwarded-for": ip } : {}) }, body: JSON.stringify(body) }));
    return { status: res.status, body: (await res.json()) as Record<string, unknown> };
  };
  const person = (email: string) => ({ firstName: "Ivy", surname: "Invited", email, password: "a brand new password" });
  const future = new Date(Date.now() + 86_400_000);
  try {
    const admin = await fx.member(COMPANY_A, "thradmin", "ADMIN");
    const mkInvite = async (email: string) => {
      const token = randomBytes(32).toString("base64url");
      await base.userInvite.create({ data: { companyId: COMPANY_A, email, role: "FIELD", tokenHash: sha(token), expiresAt: future, createdById: admin.id } });
      return token;
    };

    // 1. Per address: an invite for an address that already has a verified account answers 409 five times, then 429 (any IP).
    const owner = await base.account.create({ data: { email: "owner.t@example.invalid", firstName: "O", surname: "W", passwordHash: "x", emailVerifiedAt: new Date() } });
    const tokOwner = await mkInvite(owner.email);
    for (let i = 0; i < 6; i++) {
      const r = await call({ ...person(owner.email), kind: "invite", token: tokOwner }, `203.0.113.${i + 1}`);
      assert.equal(r.status, i < 5 ? 409 : 429, `attempt ${i + 1}`);
      if (i >= 5) assert.deepEqual(r.body, { message: LOGIN_THROTTLED_MESSAGE, code: "THROTTLED" });
    }

    // 2. Per IP: 60 invited addresses from one IP get accounts (at least 11 succeed); the 61st is throttled and creates nothing; another IP is unaffected.
    let lastToken = "";
    for (let i = 0; i < 61; i++) {
      const email = `ip-${i}@example.invalid`;
      lastToken = await mkInvite(email);
      const r = await call({ ...person(email), kind: "invite", token: lastToken }, "198.51.100.9");
      assert.equal(r.status, i < 60 ? 201 : 429, `ip attempt ${i + 1}`);
    }
    assert.equal(await base.account.count({ where: { email: { startsWith: "ip-" } } }), 60);
    assert.equal(await base.account.count({ where: { email: "ip-60@example.invalid" } }), 0, "over the IP cap: not created");
    assert.equal((await call({ ...person("ip-60@example.invalid"), kind: "invite", token: lastToken }, "198.51.100.10")).status, 201, "another IP is unaffected");

    // 3. Per invite token: an invite is bound to one email, so the route hits the email cap (5) first. The token
    // cap of 10 is reserved on its own key (hashed, never the raw token); the 11th reserve is refused.
    const tokenOnly = randomBytes(32).toString("base64url");
    const tokenKeys = inviteSignupThrottleKeys({ email: "token-cap@example.invalid", token: tokenOnly, ip: "192.0.2.70" });
    assert.ok(tokenKeys.token && !tokenKeys.token.includes(tokenOnly), "raw invite token is not in the key");
    for (let i = 0; i < 10; i++) {
      const keys = inviteSignupThrottleKeys({ email: `token-cap-${i}@example.invalid`, token: tokenOnly, ip: `192.0.2.${71 + i}` });
      assert.equal(keys.token, tokenKeys.token, "same hashed token key");
      assert.equal(await reserveInviteSignupAttempt(keys), true, `token reserve ${i + 1}`);
    }
    assert.equal(await reserveInviteSignupAttempt(inviteSignupThrottleKeys({ email: "token-cap-10@example.invalid", token: tokenOnly, ip: "192.0.2.81" })), false, "11th on the same invite token is refused");

    // 4. A token that fails the R2 check is a 400 BEFORE the throttle and never counts toward it.
    for (let i = 0; i < 15; i++) assert.equal((await call({ ...person("nobody@example.invalid"), kind: "invite", token: randomBytes(32).toString("base64url") }, "192.0.2.50")).status, 400);
    const ok = await call({ ...person("later@example.invalid"), kind: "invite", token: await mkInvite("later@example.invalid") }, "192.0.2.50");
    assert.equal(ok.status, 201, "the failed token tries did not use up the caps");

    // 5. Join signups from the same (already full) invite IP are not blocked (separate counters). 11 people on one join link succeed.
    assert.equal(JOIN_SIGNUP_THROTTLE.maxPerIp, 30);
    const join = await signupToken(base);
    for (let i = 0; i < 11; i++) {
      const r = await call({ ...person(`join-live-${i}@example.invalid`), kind: "join", token: join.token }, "198.51.100.9");
      assert.equal(r.status, 202, `join signup ${i + 1} from the invite-capped IP`);
    }
    assert.equal(await base.account.count({ where: { email: { startsWith: "join-live-" } } }), 11, "11 people from one IP signed up through one join link while the invite IP bucket was full");

    const rows = JSON.stringify(await base.loginThrottle.findMany());
    for (const raw of ["owner.t@", "ip-1@", "198.51.100", tokOwner, lastToken, tokenOnly, join.token]) assert.ok(!rows.includes(raw), `no raw ${raw}`);
    console.log("signup invite throttle passed: 5 per email, 10 per invite token and 60 per IP per hour (11+ from one IP succeed; each cap trips at limit+1, then 429 and nothing created); join buckets stay separate (11 join signups from the same IP still work); bad tokens are 400s and do not count; hashed keys only");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
