// Join-branch signup throttle (sje:/sjt:/sji: keys; DROPPABLE-THROTTLE; Sentinel Wave 1 re-check): 5 per email,
// 40 per join token and 30 per client IP per hour, never shared with the invite-branch buckets. Over the cap the
// answer is the same 202 "Check your email" (same cookie, same bcrypt work) and nothing is created or sent.
// Header-less requests skip the IP key. Hour-window rows survive the 15-minute purge. Tokens are hashed in the key.
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";

import { POST as signup } from "../src/app/api/auth/signup/route";
import { setAccountMailerForTests, type AccountMail } from "../src/lib/auth/accounts/mailer";
import {
  JOIN_SIGNUP_THROTTLE, INVITE_SIGNUP_THROTTLE, joinSignupThrottleKeys, inviteSignupThrottleKeys,
  purgeExpiredLoginThrottle, reserveInviteSignupAttempt, sendThrottleKeys
} from "../src/lib/db/login-throttle";
import { CHECK_EMAIL_MESSAGE } from "../src/lib/auth/signup-ticket";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { signupToken } from "./lib/signup-token-fixture";

async function main() {
  assertMcTestDatabaseUrl();
  assert.deepEqual([JOIN_SIGNUP_THROTTLE.maxPerEmail, JOIN_SIGNUP_THROTTLE.maxPerToken, JOIN_SIGNUP_THROTTLE.maxPerIp, JOIN_SIGNUP_THROTTLE.windowMs], [5, 40, 30, 3_600_000]);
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
    const mkJoin = async () => {
      const { randomBytes, createHash } = await import("node:crypto");
      const admin = await base.user.findFirst({ where: { email: "signup-fixture-admin@example.invalid" } });
      if (!admin) throw new Error("missing fixture admin");
      const token = randomBytes(32).toString("base64url");
      await base.joinLink.create({ data: { companyId: "cmp_geofields", tokenHash: createHash("sha256").update(token).digest("hex"), role: "FIELD", requiresApproval: true, expiresAt: new Date(Date.now() + 30 * 86_400_000), createdById: admin.id } });
      return token;
    };
    const callWith = async (email: string, ip: string | null, token: string) => {
      const res = await signup(new Request("http://localhost/api/auth/signup", {
        method: "POST", headers: { "content-type": "application/json", ...(ip ? { "x-forwarded-for": ip } : {}) },
        body: JSON.stringify({ firstName: "Send", surname: "Throttle", email, password: "a long enough pass", kind: "join", token })
      }));
      return { status: res.status, body: (await res.json()) as Record<string, unknown>, cookie: res.headers.get("set-cookie") || "" };
    };

    // Buckets are keyed separately: same email + IP + token never share a counter with invite or with send-mail keys.
    const joinKeys = joinSignupThrottleKeys({ email: "owner@example.invalid", token: tok.token, ip: "203.0.113.1" });
    const inviteKeys = inviteSignupThrottleKeys({ email: "owner@example.invalid", token: tok.token, ip: "203.0.113.1" });
    const sendKeys = sendThrottleKeys({ email: "owner@example.invalid", ip: "203.0.113.1" });
    assert.notEqual(joinKeys.email, inviteKeys.email);
    assert.notEqual(joinKeys.ip, inviteKeys.ip);
    assert.notEqual(joinKeys.token, inviteKeys.token);
    assert.notEqual(joinKeys.email, sendKeys.email);
    assert.notEqual(joinKeys.ip, sendKeys.ip);
    assert.ok(joinKeys.token && !joinKeys.token.includes(tok.token), "raw join token is not in the key");
    assert.equal(joinSignupThrottleKeys({ email: "a@example.invalid", token: "t", ip: "unknown" }).ip, null);

    // 1. Per address: a verified owner gets at most 5 "someone tried to sign up" notes an hour, from any IPs; the 6th is the same 202 and sends nothing.
    await base.account.create({ data: { email: "owner@example.invalid", firstName: "O", surname: "W", passwordHash: await hash("x-long-password", 4), emailVerifiedAt: new Date() } });
    for (let i = 0; i < 6; i++) {
      const r = await call("owner@example.invalid", `203.0.113.${i + 1}`);
      assert.equal(r.status, 202);
      assert.equal(r.body.message, CHECK_EMAIL_MESSAGE);
      assert.match(r.cookie, /gf_signup=/, "the cookie is set either way");
    }
    assert.equal(mail.filter((m) => m.to === "owner@example.invalid").length, 5, "5 notes, then nothing, same answer");

    // 2. Per IP: 30 new addresses (and at least 11) from one IP create accounts; the 31st creates nothing, same 202.
    for (let i = 0; i < 31; i++) assert.equal((await call(`new-${i}@example.invalid`, "198.51.100.9")).status, 202);
    assert.equal(await base.account.count({ where: { email: { startsWith: "new-" } } }), 30);
    assert.equal(await base.account.count({ where: { email: "new-30@example.invalid" } }), 0, "over the IP cap: not created");
    assert.equal((await call("new-30@example.invalid", "198.51.100.10")).status, 202);
    assert.equal(await base.account.count({ where: { email: "new-30@example.invalid" } }), 1, "another IP is unaffected");

    // 3. No IP known: the IP key is skipped (header-less requests do not share one key). More than the IP cap still create.
    const noipTok = await mkJoin();
    for (let i = 0; i < 32; i++) assert.equal((await callWith(`noip-${i}@example.invalid`, null, noipTok)).status, 202);
    assert.equal(await base.account.count({ where: { email: { startsWith: "noip-" } } }), 32);

    // 4. Per join token: 40 people on one fresh link (from mixed IPs, under each IP cap) create accounts; the 41st creates nothing.
    const capTok = await mkJoin();
    for (let i = 0; i < 41; i++) {
      const email = `tok-${i}@example.invalid`;
      const ip = `198.51.100.${20 + (i % 20)}`; // at most 3 per IP, well under 30
      assert.equal((await callWith(email, ip, capTok)).status, 202);
      assert.equal(await base.account.count({ where: { email } }), i < 40 ? 1 : 0, i < 40 ? `token signup ${i + 1}` : "over the token cap: not created");
    }

    // 5. Invite signups from the same IP are not blocked by a full join-IP bucket (separate counters).
    assert.equal(INVITE_SIGNUP_THROTTLE.maxPerIp, 60);
    for (let i = 0; i < 11; i++) {
      assert.equal(await reserveInviteSignupAttempt(inviteSignupThrottleKeys({ email: `cross-${i}@example.invalid`, token: `invite-tok-${i}`, ip: "198.51.100.9" })), true, `invite reserve ${i + 1} after a full join IP cap`);
    }

    // 6. Hour-window rows survive the 15-minute purge; rows idle for over an hour go.
    const keys = joinSignupThrottleKeys({ email: "owner@example.invalid", token: tok.token, ip: "203.0.113.1" });
    await base.loginThrottle.update({ where: { keyHash: keys.email }, data: { updatedAt: new Date(Date.now() - 30 * 60_000), lockedUntil: null } });
    await purgeExpiredLoginThrottle();
    assert.ok(await base.loginThrottle.findUnique({ where: { keyHash: keys.email } }), "30 min idle: kept (hour window)");
    await base.loginThrottle.update({ where: { keyHash: keys.email }, data: { updatedAt: new Date(Date.now() - 61 * 60_000) } });
    await purgeExpiredLoginThrottle();
    assert.equal(await base.loginThrottle.findUnique({ where: { keyHash: keys.email } }), null, "61 min idle: purged");

    // 7. Hashed keys only (no raw email, IP or token).
    const rows = JSON.stringify(await base.loginThrottle.findMany());
    for (const raw of ["owner@", "new-1", "198.51.100", "203.0.113", tok.token, noipTok, capTok]) assert.ok(!rows.includes(raw), `no raw ${raw}`);
    console.log("signup join throttle passed: 5 per email, 40 per join token and 30 per IP per hour (11+ from one IP succeed; each cap trips at limit+1); over the cap the same 202 and cookie, nothing created or sent; invite buckets stay separate; no IP -> IP key skipped; hour rows survive the 15-minute purge; hashed keys only");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
