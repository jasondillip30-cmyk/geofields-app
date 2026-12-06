// Sentinel auth-core review (reviews/multi-company-authcore-sentinel.md), must-fix 3 and should-fixes 6, 7:
// - enrolment needs a verified email (proof of the mailbox through the stubbed mailer) and its ticket is bound to
//   the enrolling session (`jti`): another session of the same account cannot finish it;
// - one key per purpose (HKDF from AUTH_SECRET): 2FA challenge, enrolment ticket and verify step tokens signed with
//   the raw secret or another purpose's key are refused; algorithms pinned to HS256;
// - `__Host-gf_session` in production builds (Secure, Path=/), `gf_session` in local dev;
// - LoginSession rows dead for over a day are pruned in bounded batches.
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { SignJWT } from "jose";
import { NextRequest, type NextResponse } from "next/server";

import { POST as confirm } from "../src/app/api/account/2fa/confirm/route";
import { POST as enroll } from "../src/app/api/account/2fa/enroll/route";
import { settleAfterResponseForTests } from "../src/lib/after-response";
import { POST as login } from "../src/app/api/auth/login/route";
import { POST as verifyCode } from "../src/app/api/auth/verify-email/route";
import { POST as resend } from "../src/app/api/auth/verify-email/resend/route";
import { createLoginSession, pruneLoginSessions } from "../src/lib/auth/accounts/login-sessions";
import { setAccountMailerForTests, type AccountMail } from "../src/lib/auth/accounts/mailer";
import { totpCode } from "../src/lib/auth/accounts/totp";
import { purposeKey } from "../src/lib/auth/purpose-keys";
import { resolveAuthSecretBytes } from "../src/lib/auth/secret";
import { signTwoFactorChallenge, signVerifyStepToken, verifyTwoFactorChallenge, verifyVerifyStepToken } from "../src/lib/auth/session";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const base = new PrismaClient();
  const mail: AccountMail[] = [];
  setAccountMailerForTests({ async send(m) { mail.push(m); } });
  let ip = 0;
  const signIn = async (email: string, password: string) => {
    const res = await login(new Request("http://localhost/api/auth/login", {
      method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `192.0.2.${++ip}` }, body: JSON.stringify({ email, password })
    }));
    return { body: await res.json(), token: (res as NextResponse).cookies.get("gf_session")?.value };
  };
  const call = async (handler: (r: NextRequest) => Promise<Response>, path: string, token: string, body: unknown = {}) => {
    const res = await handler(new NextRequest("http://localhost" + path, {
      method: "POST", headers: { "content-type": "application/json", cookie: "gf_session=" + token, "x-forwarded-for": `198.51.100.${++ip % 250}` }, body: JSON.stringify(body)
    }));
    const out = { status: res.status, body: await res.json(), res: res as NextResponse };
    await settleAfterResponseForTests();
    return out;
  };
  try {
    assert.equal(await base.user.count(), 0, "start with an empty disposable database");

    // 1. Migrated Admin (unverified account, password): enrolment-only session; enrolment refused until the email is
    //    verified through the (stubbed) mailer; then it works, and the ticket is bound to this session.
    const pw = "admin long password";
    const acct = await base.account.create({ data: { email: "mig.admin@example.invalid", firstName: "Mig", surname: "Admin", passwordHash: await hash(pw, 4) } });
    await base.user.create({ data: { companyId: "cmp_geofields", email: acct.email, fullName: "Mig Admin", passwordHash: "legacy-not-a-login", role: "ADMIN", accountId: acct.id } });
    const s1 = await signIn(acct.email, pw);
    assert.equal(s1.body.needs2faEnrollment, true);
    const t1 = s1.token!;
    const refused = await call(enroll, "/api/account/2fa/enroll", t1);
    assert.equal(refused.status, 403);
    assert.equal(refused.body.code, "EMAIL_VERIFICATION_REQUIRED");
    assert.equal(refused.body.next, "/verify-email");
    assert.equal(refused.body.secret, undefined, "no secret before the mailbox is proven");
    assert.equal((await call(resend, "/api/auth/verify-email/resend", t1)).status, 202);
    const sent = mail.filter((m): m is Extract<AccountMail, { kind: "verify_email" }> => m.kind === "verify_email" && m.to === acct.email);
    assert.equal(sent.length, 1, "code sent through the mailer interface");
    const verified = await call(verifyCode, "/api/auth/verify-email", t1, { code: sent[0].code });
    assert.deepEqual(verified.body, { verified: true, next: null }, "signed-in password session: password kept, session carries on");
    const begun = await call(enroll, "/api/account/2fa/enroll", t1);
    assert.equal(begun.status, 200);
    const s2 = await signIn(acct.email, pw); // a second session of the same account (e.g. an attacker with the password)
    const code = totpCode(begun.body.secret);
    const stolen = await call(confirm, "/api/account/2fa/confirm", s2.token!, { ticket: begun.body.ticket, code });
    assert.equal(stolen.status, 400, "another session of the same account cannot finish the enrolment");
    assert.equal((await base.account.findUniqueOrThrow({ where: { id: acct.id } })).totpEnrolledAt, null);
    const done = await call(confirm, "/api/account/2fa/confirm", t1, { ticket: begun.body.ticket, code });
    assert.equal(done.status, 200);
    assert.equal(done.body.recoveryCodes.length, 10);

    // 2. One key per purpose; HS256 pinned.
    const raw = (claims: Record<string, unknown>, key: Uint8Array = resolveAuthSecretBytes(), alg = "HS256") =>
      new SignJWT(claims).setProtectedHeader({ alg }).setIssuedAt().setExpirationTime("5m").sign(key);
    const good = await signTwoFactorChallenge({ accountId: acct.id, challengeId: "c1" });
    assert.deepEqual(await verifyTwoFactorChallenge(good), { accountId: acct.id, challengeId: "c1" });
    assert.equal(await verifyTwoFactorChallenge(await raw({ typ: "2fa", accountId: acct.id, cid: "c2" })), null, "challenge with the session key");
    assert.equal(await verifyTwoFactorChallenge(await raw({ typ: "2fa", accountId: acct.id, cid: "c3" }, purposeKey("verify-step"))), null, "challenge with another purpose's key");
    assert.ok(await verifyTwoFactorChallenge(await raw({ typ: "2fa", accountId: acct.id, cid: "c4" }, purposeKey("2fa-challenge"))), "control: its own key");
    assert.equal(await verifyTwoFactorChallenge(await raw({ typ: "2fa", accountId: acct.id, cid: "c5" }, new Uint8Array(64).fill(1), "HS512")), null, "other algorithm");
    const step = await signVerifyStepToken({ accountId: acct.id, sv: 3 });
    assert.deepEqual(await verifyVerifyStepToken(step), { accountId: acct.id, sv: 3 });
    assert.equal(await verifyVerifyStepToken(await raw({ typ: "verify", accountId: acct.id, sv: 3 })), null, "verify step with the session key");
    assert.equal(await verifyVerifyStepToken(await raw({ typ: "verify", accountId: acct.id, sv: 3 }, purposeKey("2fa-challenge"))), null);
    // An enrolment ticket signed with the session key (as before) is refused.
    const other = await base.account.create({ data: { email: "enrol2@example.invalid", firstName: "E", surname: "Two", passwordHash: await hash(pw, 4), emailVerifiedAt: new Date() } });
    await base.user.create({ data: { companyId: "cmp_geofields", email: other.email, fullName: "E Two", passwordHash: "legacy-not-a-login", role: "MANAGER", accountId: other.id } });
    const s4 = await signIn(other.email, pw);
    const b4 = await call(enroll, "/api/account/2fa/enroll", s4.token!);
    const [, payloadPart] = String(b4.body.ticket).split(".");
    const payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
    assert.ok(payload.jti, "ticket names the session");
    const forged = await raw({ typ: payload.typ, accountId: payload.accountId, jti: payload.jti, enc: payload.enc });
    assert.equal((await call(confirm, "/api/account/2fa/confirm", s4.token!, { ticket: forged, code: totpCode(b4.body.secret) })).status, 400, "ticket on the session key refused");
    const ok4 = await call(confirm, "/api/account/2fa/confirm", s4.token!, { ticket: b4.body.ticket, code: totpCode(b4.body.secret) });
    assert.equal(ok4.status, 200);

    // 3. Cookie name: __Host- in production builds, plain in local dev; Secure + Path=/ in production.
    assert.match(String(ok4.res.headers.get("set-cookie")), /^gf_session=/, "dev name");
    const prod = execFileSync(process.execPath, ["--import", "tsx", "-e", `
      const { NextResponse } = require("next/server");
      const cfg = require("./src/lib/auth/session-config.ts");
      const s = require("./src/lib/auth/session.ts");
      const r = NextResponse.json({});
      s.setSessionCookie(r, "x");
      process.stdout.write(JSON.stringify({ name: cfg.SESSION_COOKIE_NAME, header: r.headers.get("set-cookie") }));
    `], { env: { ...process.env, NODE_ENV: "production" }, cwd: process.cwd() }).toString();
    const parsed = JSON.parse(prod) as { name: string; header: string };
    assert.equal(parsed.name, "__Host-gf_session");
    assert.match(parsed.header, /^__Host-gf_session=x;/);
    assert.match(parsed.header, /Secure/i);
    assert.match(parsed.header, /Path=\//);
    assert.doesNotMatch(parsed.header, /Domain=/i);

    // 4. LoginSession pruning: rows dead for over a day go (bounded), live and recently dead ones stay.
    await base.loginSession.deleteMany();
    const day = 24 * 60 * 60 * 1000;
    const ago = (ms: number) => new Date(Date.now() - ms);
    const mk = (expiresAt: Date, revokedAt: Date | null) => base.loginSession.create({ data: { accountId: acct.id, membershipId: null, amr: ["pwd"], expiresAt, revokedAt } });
    const live = await mk(new Date(Date.now() + 3600_000), null);
    const recentlyRevoked = await mk(new Date(Date.now() + 3600_000), ago(3600_000));
    const recentlyExpired = await mk(ago(3600_000), null);
    for (let i = 0; i < 3; i++) await mk(ago(2 * day), null);
    for (let i = 0; i < 2; i++) await mk(new Date(Date.now() + 3600_000), ago(2 * day));
    assert.equal(await pruneLoginSessions(3), 3, "bounded");
    assert.equal(await pruneLoginSessions(), 2);
    assert.deepEqual((await base.loginSession.findMany({ select: { id: true } })).map((r) => r.id).sort(), [live.id, recentlyRevoked.id, recentlyExpired.id].sort());
    await mk(ago(3 * day), null);
    await createLoginSession({ accountId: acct.id, membershipId: null, amr: ["pwd"], random: () => 0.99 });
    assert.equal(await base.loginSession.count(), 5, "no prune on most issues");
    await createLoginSession({ accountId: acct.id, membershipId: null, amr: ["pwd"], random: () => 0 });
    assert.equal(await base.loginSession.count(), 5, "a lucky issue prunes the dead row (and adds its own)");

    console.log("sentinel auth-core passed: enrolment needs a verified email (code through the stub mailer) and its ticket is bound to the enrolling session; per-purpose HKDF keys for challenge/enrolment/verify-step tokens, HS256 pinned; __Host-gf_session (Secure, Path=/) in production builds; dead LoginSession rows pruned in bounded batches");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
