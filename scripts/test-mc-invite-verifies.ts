// Wave 1 (staff-batch-plan section 9, Resend deferred): a live invite bound to an email proves that email. Signing up with it creates
// the account already verified and sends NO mail; an unverified account someone else made for that address is taken over (password
// replaced, sessions ended, codes revoked); a verified account is left alone; a join link NEVER verifies at signup.
// Local disposable Postgres only.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";

import { POST as signup } from "../src/app/api/auth/signup/route";
import { acceptInvite } from "../src/lib/auth/accounts/joining";
import { setAccountMailerForTests, type AccountMail } from "../src/lib/auth/accounts/mailer";
import { hashAccountPassword, verifyAccountPassword } from "../src/lib/auth/accounts/passwords";
import { SIGNUP_ACCOUNT_EXISTS_MESSAGE, SIGNUP_INVITE_READY_MESSAGE } from "../src/lib/auth/signup-messages";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const sha = (v: string) => createHash("sha256").update(v).digest("hex");

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  const mail: AccountMail[] = [];
  setAccountMailerForTests({ async send(m) { mail.push(m); } });
  let ip = 0;
  const call = async (body: Record<string, unknown>) => {
    const res = await signup(new Request("http://localhost/api/auth/signup", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `203.0.113.${++ip % 250}` }, body: JSON.stringify(body) }));
    return { status: res.status, body: (await res.json()) as Record<string, unknown>, setCookie: res.headers.get("set-cookie") || "" };
  };
  const person = (email: string, password = "a brand new password") => ({ firstName: "Ivy", surname: "Invited", email, password });
  const future = new Date(Date.now() + 86_400_000);
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const admin = await fx.member(COMPANY_A, "invadmin", "ADMIN");
    const mkInvite = async (email: string) => {
      const token = randomBytes(32).toString("base64url");
      const row = await base.userInvite.create({ data: { companyId: COMPANY_A, email, role: "FIELD", tokenHash: sha(token), expiresAt: future, createdById: admin.id } });
      return { token, row };
    };

    // 1. A new address with its invite: created verified, no mail, no signup ticket, no verification rows, password works.
    const inv1 = await mkInvite("ivy@example.invalid");
    const r1 = await call({ ...person(" Ivy@Example.invalid "), kind: "invite", token: inv1.token });
    assert.deepEqual([r1.status, r1.body.message, r1.body.verified, r1.setCookie], [201, SIGNUP_INVITE_READY_MESSAGE, true, ""]);
    assert.equal(r1.body.next, "/login?next=/invite");
    const a1 = await base.account.findUniqueOrThrow({ where: { email: "ivy@example.invalid" } });
    assert.ok(a1.emailVerifiedAt, "the invite verified the address");
    assert.equal(await verifyAccountPassword("a brand new password", a1.passwordHash), true);
    assert.equal(mail.length, 0, "no verification mail, nothing else mailed");
    assert.equal(await base.accountToken.count({ where: { accountId: a1.id } }), 0, "no verification code or link was made");
    assert.deepEqual((await base.accountEvent.findMany({ where: { accountId: a1.id }, select: { type: true } })).map((e) => e.type).sort(), ["email_verified", "signup"]);
    assert.equal((await base.userInvite.findUniqueOrThrow({ where: { id: inv1.row.id } })).acceptedAt, null, "signing up did not use the invite up");
    const accepted = await acceptInvite(a1.id, inv1.token);
    assert.equal(accepted.ok && accepted.state, "active", "and it still accepts afterwards");

    // 2. An unverified account for the address already exists (someone typed it first, with a password, a live code and a session):
    //    the invited person takes it over; the other password stops working, sessions end, the code is revoked.
    const inv2 = await mkInvite("squat@example.invalid");
    const squatter = await base.account.create({ data: { email: "squat@example.invalid", firstName: "Sam", surname: "Squatter", passwordHash: await hashAccountPassword("squatters password") } });
    await base.accountToken.create({ data: { kind: "VERIFY_EMAIL", accountId: squatter.id, email: squatter.email, linkTokenHash: sha("squat-link"), codeHash: "x", expiresAt: future } });
    const session = await base.loginSession.create({ data: { accountId: squatter.id, amr: ["pwd"], expiresAt: future } });
    const r2 = await call({ ...person("squat@example.invalid", "the real owners password"), kind: "invite", token: inv2.token });
    assert.equal(r2.status, 201);
    const a2 = await base.account.findUniqueOrThrow({ where: { id: squatter.id } });
    assert.ok(a2.emailVerifiedAt);
    assert.equal(await verifyAccountPassword("squatters password", a2.passwordHash), false, "the squatter's password no longer works");
    assert.equal(await verifyAccountPassword("the real owners password", a2.passwordHash), true);
    assert.equal(a2.firstName, "Ivy");
    assert.ok(a2.sessionVersion > squatter.sessionVersion, "session version bumped");
    assert.ok((await base.loginSession.findUniqueOrThrow({ where: { id: session.id } })).revokedAt, "the squatter's session ended");
    assert.equal(await base.accountToken.count({ where: { accountId: squatter.id, kind: "VERIFY_EMAIL", usedAt: null, revokedAt: null } }), 0, "the live code is revoked");
    assert.equal(mail.length, 0);

    // 3. A VERIFIED account for the address is left alone: 409, nothing changed, nothing mailed.
    const inv3 = await mkInvite("owner@example.invalid");
    const owner = await base.account.create({ data: { email: "owner@example.invalid", firstName: "Olga", surname: "Owner", passwordHash: await hashAccountPassword("owners own password"), emailVerifiedAt: new Date() } });
    const r3 = await call({ ...person("owner@example.invalid", "attacker chosen password"), kind: "invite", token: inv3.token });
    assert.deepEqual([r3.status, r3.body.code, r3.body.message], [409, "ACCOUNT_EXISTS", SIGNUP_ACCOUNT_EXISTS_MESSAGE]);
    const o3 = await base.account.findUniqueOrThrow({ where: { id: owner.id } });
    assert.equal(o3.passwordHash, owner.passwordHash);
    assert.equal(o3.firstName, "Olga");
    assert.equal(o3.sessionVersion, owner.sessionVersion);
    assert.equal(mail.length, 0);

    // 4. The invite is for one address: another address is refused and nothing is created (the R2 rule still holds).
    const before = await base.account.count();
    const r4 = await call({ ...person("other@example.invalid"), kind: "invite", token: inv3.token });
    assert.equal(r4.status, 400);
    assert.equal(await base.account.count(), before);
    // A dead invite gives no verification either.
    const dead = await mkInvite("dead@example.invalid");
    await base.userInvite.update({ where: { id: dead.row.id }, data: { revokedAt: new Date() } });
    assert.equal((await call({ ...person("dead@example.invalid"), kind: "invite", token: dead.token })).status, 400);
    assert.equal(await base.account.count({ where: { email: "dead@example.invalid" } }), 0);

    // 5. A join link NEVER verifies at signup: the account is unverified, the normal verification mail path runs (202).
    const joinToken = randomBytes(32).toString("base64url");
    await base.joinLink.create({ data: { companyId: COMPANY_A, tokenHash: sha(joinToken), role: "FIELD", requiresApproval: true, expiresAt: future, createdById: admin.id } });
    const r5 = await call({ ...person("joiner@example.invalid"), kind: "join", token: joinToken });
    assert.equal(r5.status, 202);
    const a5 = await base.account.findUniqueOrThrow({ where: { email: "joiner@example.invalid" } });
    assert.equal(a5.emailVerifiedAt, null, "a join link does not verify");
    assert.equal(mail.filter((m) => m.kind === "verify_email").length, 1);
    // ...and a join token offered as an invite is refused (kind mismatch), so it cannot reach the verifying branch.
    assert.equal((await call({ ...person("sneaky@example.invalid"), kind: "invite", token: joinToken })).status, 400);
    assert.equal(await base.account.count({ where: { email: "sneaky@example.invalid" } }), 0);

    console.log("invite verifies passed: an invite bound to the address creates a verified account without any mail; an unverified squatter account is taken over (password replaced, sessions ended, codes revoked); a verified account is untouched; a join link never verifies");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
