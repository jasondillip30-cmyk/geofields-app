// Sentinel S2 (DROPPABLE-THROTTLE): the invite branch of POST /api/auth/signup has the same `s:` send throttle as the join branch:
// at most 5 attempts per address and 10 per client IP per hour; over the cap nothing is created and the answer is a 429.
// A valid token and its address are still needed first (a bad token is a 400 and does not count). Local disposable Postgres only.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";

import { POST as signup } from "../src/app/api/auth/signup/route";
import { setAccountMailerForTests } from "../src/lib/auth/accounts/mailer";
import { LOGIN_THROTTLED_MESSAGE, SEND_THROTTLE } from "../src/lib/db/login-throttle";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const sha = (v: string) => createHash("sha256").update(v).digest("hex");

async function main() {
  assertMcTestDatabaseUrl();
  assert.deepEqual([SEND_THROTTLE.maxPerEmail, SEND_THROTTLE.maxPerIp], [5, 10]);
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
    for (let i = 0; i < 7; i++) {
      const r = await call({ ...person(owner.email), kind: "invite", token: tokOwner }, `203.0.113.${i + 1}`);
      assert.equal(r.status, i < 5 ? 409 : 429, `attempt ${i + 1}`);
      if (i >= 5) assert.deepEqual(r.body, { message: LOGIN_THROTTLED_MESSAGE, code: "THROTTLED" });
    }

    // 2. Per IP: 10 invited addresses from one IP get accounts; the 11th is throttled and creates nothing; another IP is unaffected.
    let lastToken = "";
    for (let i = 0; i < 11; i++) {
      const email = `ip-${i}@example.invalid`;
      lastToken = await mkInvite(email);
      const r = await call({ ...person(email), kind: "invite", token: lastToken }, "198.51.100.9");
      assert.equal(r.status, i < 10 ? 201 : 429, `ip attempt ${i + 1}`);
    }
    assert.equal(await base.account.count({ where: { email: "ip-10@example.invalid" } }), 0, "over the IP cap: not created");
    assert.equal((await call({ ...person("ip-10@example.invalid"), kind: "invite", token: lastToken }, "198.51.100.10")).status, 201, "another IP is unaffected");

    // 3. A token that fails the R2 check is a 400 BEFORE the throttle and never counts toward it.
    for (let i = 0; i < 15; i++) assert.equal((await call({ ...person("nobody@example.invalid"), kind: "invite", token: randomBytes(32).toString("base64url") }, "192.0.2.50")).status, 400);
    const ok = await call({ ...person("later@example.invalid"), kind: "invite", token: await mkInvite("later@example.invalid") }, "192.0.2.50");
    assert.equal(ok.status, 201, "the failed token tries did not use up the caps");
    console.log("signup invite throttle passed: the invite branch has the s: caps (5 per address, 10 per IP per hour, then 429 and nothing created); bad tokens are 400s and do not count");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
