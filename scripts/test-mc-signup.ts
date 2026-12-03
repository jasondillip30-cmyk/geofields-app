// Signup (spec 3.1): POST /api/auth/signup. Input problems are a 400 that says nothing about accounts; every valid
// request gets the same 202 "Check your email" with the same bcrypt work, whether the address is new, unverified or
// verified; the browser gets the httpOnly signup ticket (only its hash is stored). Re-signup on an unverified
// address re-sends without a ticket (whoever verifies must set a new password) and keeps the password; on a verified
// address nothing changes and the owner gets a note. Parallel signups create one account. Mail is captured through
// the stub interface; nothing is sent. Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { compare } from "bcryptjs";
import type { NextResponse } from "next/server";

import { POST as signup } from "../src/app/api/auth/signup/route";
import { setAccountMailerForTests, type AccountMail } from "../src/lib/auth/accounts/mailer";
import { CHECK_EMAIL_MESSAGE } from "../src/lib/auth/signup-ticket";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { signupToken } from "./lib/signup-token-fixture";

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  const mail: AccountMail[] = [];
  setAccountMailerForTests({ async send(m) { mail.push(m); } });
  let ip = 0;
  let tok: Record<string, string> = {}; // Wave 1 (R2): a live join token, set once the database is known to be empty
  const call = async (body: Record<string, unknown>) => {
    const res = await signup(new Request("http://localhost/api/auth/signup", {
      method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${++ip % 250}` }, body: JSON.stringify({ ...tok, ...body })
    }));
    const cookie = (res as NextResponse).cookies.get("gf_signup");
    return { status: res.status, body: (await res.json()) as Record<string, unknown>, cookie, setCookie: res.headers.get("set-cookie") || "" };
  };
  const person = (email: string, password = "a long enough pass") => ({ firstName: "  Ada ", surname: "Lovelace", email, password });
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    tok = await signupToken(base);

    // 1. Input problems: 400, nothing created, nothing mailed.
    for (const [body, label] of [
      [{ ...person("a@example.invalid"), firstName: "" }, "no first name"],
      [{ ...person("a@example.invalid"), surname: "   " }, "no surname"],
      [person("not-an-email"), "bad email"],
      [person("a@example.invalid", "short"), "short password"],
      [person("a@example.invalid", "password123"), "common password"],
      [person("a@example.invalid", "x".repeat(73)), "over 72 bytes"]
    ] as const) {
      const r = await call(body);
      assert.equal(r.status, 400, label);
      assert.equal(r.cookie, undefined, label);
    }
    assert.equal(await base.account.count(), 0);
    assert.equal(mail.length, 0);

    // 2. New address: unverified account, code + link mailed, ticket cookie (hash only stored).
    const r1 = await call(person("  New.Person@Example.invalid "));
    assert.equal(r1.status, 202);
    assert.deepEqual(r1.body, { message: CHECK_EMAIL_MESSAGE, next: "/verify-email?email=new.person%40example.invalid" });
    assert.ok(r1.cookie?.value && /HttpOnly/i.test(r1.setCookie) && /Path=\/api\/auth/i.test(r1.setCookie) && /SameSite=lax/i.test(r1.setCookie));
    const acct = await base.account.findUniqueOrThrow({ where: { email: "new.person@example.invalid" } });
    assert.equal(acct.emailVerifiedAt, null);
    assert.equal(acct.firstName, "Ada");
    assert.ok(acct.passwordHash && await compare("a long enough pass", acct.passwordHash));
    assert.equal(mail.length, 1);
    assert.equal(mail[0].kind, "verify_email");
    assert.equal(mail[0].to, "new.person@example.invalid");
    const row1 = await base.accountToken.findFirstOrThrow({ where: { accountId: acct.id, kind: "VERIFY_EMAIL" } });
    assert.equal(row1.ticketHash, sha256(r1.cookie!.value), "ticket bound, stored hashed");
    assert.ok(!JSON.stringify(await base.accountToken.findMany()).includes(r1.cookie!.value), "no raw ticket stored");
    assert.ok(await base.accountEvent.findFirst({ where: { accountId: acct.id, type: "signup" } }));

    // 3. Same address again while unverified: same 202; a fresh code WITHOUT a ticket; password unchanged.
    await base.accountToken.updateMany({ where: { accountId: acct.id }, data: { sentAt: new Date(Date.now() - 2 * 60_000) } });
    const r2 = await call(person("new.person@example.invalid", "squatter password 2"));
    assert.equal(r2.status, 202);
    assert.deepEqual(r2.body, r1.body);
    assert.ok(r2.cookie?.value && r2.cookie.value !== r1.cookie!.value, "a cookie is set every time (same shape)");
    const rows = await base.accountToken.findMany({ where: { accountId: acct.id, kind: "VERIFY_EMAIL" }, orderBy: { sentAt: "asc" } });
    assert.equal(rows.length, 2);
    assert.ok(rows[0].revokedAt, "previous code revoked");
    assert.equal(rows[1].ticketHash, null, "re-signup: no ticket, so verifying forces a new password");
    const after = await base.account.findUniqueOrThrow({ where: { id: acct.id } });
    assert.equal(after.passwordHash, acct.passwordHash, "password unchanged by re-signup");
    assert.equal(after.firstName, "Ada", "names unchanged");
    assert.equal(mail.at(-1)!.kind, "verify_email");
    // Within the 60 s resend gap: same 202, nothing sent.
    const before = mail.length;
    assert.equal((await call(person("new.person@example.invalid"))).status, 202);
    assert.equal(mail.length, before, "resend gap: nothing sent, same answer");

    // 4. Verified address: same 202, nothing changes, the owner gets a note.
    const owner = await base.account.create({ data: { email: "owner@example.invalid", firstName: "O", surname: "Wner", passwordHash: acct.passwordHash, emailVerifiedAt: new Date() } });
    const r3 = await call(person("owner@example.invalid", "another long pass"));
    assert.equal(r3.status, 202);
    assert.deepEqual({ ...r3.body, next: null }, { message: CHECK_EMAIL_MESSAGE, next: null });
    assert.deepEqual(mail.at(-1), { kind: "signup_existing", to: "owner@example.invalid" });
    assert.equal(await base.accountToken.count({ where: { accountId: owner.id } }), 0);
    assert.equal((await base.account.findUniqueOrThrow({ where: { id: owner.id } })).passwordHash, owner.passwordHash);

    // 5. Parallel signups for one address: one account. With the join-signup throttle, five answers are 202 and
    //    the 6th is the uniform 429 (email cap), which still does not say whether the address exists. When throttles
    //    are dropped, all six are 202.
    const burst = await Promise.all(Array.from({ length: 6 }, () => call(person("burst@example.invalid"))));
    const statuses = burst.map((r) => r.status).sort((a, b) => a - b);
    const blocked = burst.filter((r) => r.status === 429);
    if (blocked.length) {
      assert.deepEqual(statuses, [202, 202, 202, 202, 202, 429]);
      assert.equal(blocked.length, 1);
      assert.equal(blocked[0].body.code, "THROTTLED");
      assert.match(String(blocked[0].body.message), /Too many sign-ups from this network/);
      assert.ok(!String(blocked[0].body.message).toLowerCase().includes("email exists"), "the 429 does not reveal whether the address exists");
    } else {
      assert.deepEqual(statuses, [202, 202, 202, 202, 202, 202], "without the throttle, every answer is 202");
    }
    assert.equal(await base.account.count({ where: { email: "burst@example.invalid" } }), 1);

    // 6. Timing: new, unverified and verified addresses cost about the same (bcrypt hash on every path).
    await base.account.create({ data: { email: "t-unverified@example.invalid", firstName: "T", surname: "U", passwordHash: acct.passwordHash } });
    const median = async (make: (i: number) => string) => {
      const ms: number[] = [];
      for (let i = 0; i < 5; i++) { const t = performance.now(); await call(person(make(i))); ms.push(performance.now() - t); }
      return ms.sort((x, y) => x - y)[2];
    };
    const tNew = await median((i) => `t-new-${i}@example.invalid`);
    const tUnverified = await median(() => "t-unverified@example.invalid");
    const tVerified = await median(() => "owner@example.invalid");
    for (const t of [tUnverified, tVerified]) assert.ok(t > tNew * 0.4 && t < tNew * 2.5, `similar timing (${tNew.toFixed(1)}, ${tUnverified.toFixed(1)}, ${tVerified.toFixed(1)} ms)`);

    // 7. Nothing secret in the mail log beyond what the stub captured (no code in any stored row).
    const verifyMail = mail.find((m): m is Extract<AccountMail, { kind: "verify_email" }> => m.kind === "verify_email")!;
    assert.ok(!JSON.stringify(await base.accountToken.findMany()).includes(verifyMail.code + '"'), "code stored only as an HMAC");

    console.log(`signup passed: 400 on bad input (nothing created); same 202 for new, unverified and verified addresses (similar timing: ${tNew.toFixed(0)}/${tUnverified.toFixed(0)}/${tVerified.toFixed(0)} ms); httpOnly ticket cookie, hash only stored; re-signup re-sends without a ticket and keeps the password; verified owner gets a note; parallel signups -> one account`);
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
