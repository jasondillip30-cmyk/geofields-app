// Email verification (spec 3.1) through the routes: code (POST /api/auth/verify-email), link (POST .../link, the page
// only shows a button), re-send (.../resend) and the set-password step (.../password). The signup ticket or a
// password session of the same account keeps the password; anything else clears it, ends every session and asks for
// a new one (10-minute `verify` step cookie, single use). One generic 400 for every failure; one 202 for every
// re-send. A signed-in `account` session is re-issued after verifying (old one revoked); a company session carries on.
// Mail goes through the stub interface (captured here); nothing is sent. Local disposable Postgres only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { SignJWT } from "jose";
import type { NextResponse } from "next/server";

import { GET as memberships } from "../src/app/api/account/memberships/route";
import { POST as login } from "../src/app/api/auth/login/route";
import { settleAfterResponseForTests } from "../src/lib/after-response";
import { POST as signup } from "../src/app/api/auth/signup/route";
import { POST as verifyCode } from "../src/app/api/auth/verify-email/route";
import { POST as verifyLink } from "../src/app/api/auth/verify-email/link/route";
import { POST as setPassword } from "../src/app/api/auth/verify-email/password/route";
import { POST as resend } from "../src/app/api/auth/verify-email/resend/route";
import { GET as listClients } from "../src/app/api/clients/route";
import { VERIFY_FAILURE_MESSAGE } from "../src/lib/auth/accounts/email-verification";
import { accountMailIsConfigured, setAccountMailerForTests, type AccountMail } from "../src/lib/auth/accounts/mailer";
import { resolveAuthSecretBytes } from "../src/lib/auth/secret";
import { verifyAnySessionToken } from "../src/lib/auth/session";
import { MAIL_UNCONFIGURED_VERIFY_MESSAGE, RESEND_MESSAGE, STEP_EXPIRED_MESSAGE } from "../src/lib/auth/verify-email-flow";
import { middleware } from "../src/middleware";
import { NextRequest } from "next/server";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { signupToken } from "./lib/signup-token-fixture";

type Jar = Record<string, string>;
type Result = { status: number; body: Record<string, any>; set: Record<string, string | undefined> }; // eslint-disable-line @typescript-eslint/no-explicit-any

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  const mail: AccountMail[] = [];
  setAccountMailerForTests({ async send(m) { mail.push(m); } });
  let ip = 0;
  const post = async (handler: (r: Request) => Promise<Response>, path: string, body: unknown, jar: Jar = {}): Promise<Result> => {
    const cookie = Object.entries(jar).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await handler(new Request("http://localhost" + path, {
      method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `192.0.2.${++ip % 250}`, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body)
    }));
    const set: Record<string, string | undefined> = {};
    for (const c of (res as NextResponse).cookies.getAll()) set[c.name] = c.value;
    await settleAfterResponseForTests();
    return { status: res.status, body: await res.json(), set };
  };
  const get = async (handler: (r: NextRequest) => Promise<Response>, path: string, session: string) => {
    const res = await handler(new NextRequest("http://localhost" + path, { headers: { cookie: "gf_session=" + session } }));
    return { status: res.status, body: await res.json() };
  };
  const lastCode = (to: string) => {
    const m = mail.filter((x): x is Extract<AccountMail, { kind: "verify_email" }> => x.kind === "verify_email" && x.to === to).at(-1);
    assert.ok(m, `a code was mailed to ${to}`);
    return { code: m.code, token: new URL("http://x" + m.linkPath).searchParams.get("token")! };
  };
  let tok: Record<string, string> = {}; // Wave 1 (R2): a live join token
  const doSignup = (email: string, password: string) => post(signup, "/api/auth/signup", { firstName: "Ver", surname: "Ify", email, password, ...tok });
  const signIn = (email: string, password: string) => post(login, "/api/auth/login", { email, password });
  const wrong = (code: string) => (code === "000000" ? "111111" : "000000");
  const failed = { status: 400, message: VERIFY_FAILURE_MESSAGE };
  const backdate = (email: string) => base.accountToken.updateMany({ where: { email }, data: { sentAt: new Date(Date.now() - 2 * 60_000) } });
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    tok = await signupToken(base);

    // 1. Same browser (signup ticket), not signed in: code verifies, password kept, signed in (F9); ticket cookie cleared.
    const s1 = await doSignup("same@example.invalid", "first long password");
    const t1 = s1.set.gf_signup!;
    const c1 = lastCode("same@example.invalid");
    const miss = await post(verifyCode, "/api/auth/verify-email", { email: "same@example.invalid", code: wrong(c1.code) }, { gf_signup: t1 });
    assert.deepEqual({ status: miss.status, message: miss.body.message }, failed);
    for (const body of [{ email: "nobody@example.invalid", code: c1.code }, { email: "same@example.invalid", code: "12345" }, { code: c1.code }, {}]) {
      const r = await post(verifyCode, "/api/auth/verify-email", body, { gf_signup: t1 });
      assert.deepEqual({ status: r.status, message: r.body.message }, failed, JSON.stringify(body));
    }
    const ok1 = await post(verifyCode, "/api/auth/verify-email", { email: " SAME@example.invalid ", code: c1.code }, { gf_signup: t1 });
    assert.equal(ok1.status, 200);
    // F9 (Scout block 5): the signup browser lands signed in (a verified account with no company: the picker).
    assert.deepEqual(ok1.body, { verified: true, user: null, needs2faEnrollment: false, emailVerified: true, next: "/choose-company" });
    assert.ok(ok1.set.gf_session, "signed in");
    assert.equal(ok1.set.gf_signup, "", "signup ticket cleared");
    assert.ok((await base.account.findUniqueOrThrow({ where: { email: "same@example.invalid" } })).emailVerifiedAt);
    const again = await post(verifyCode, "/api/auth/verify-email", { email: "same@example.invalid", code: c1.code }, { gf_signup: t1 });
    assert.deepEqual({ status: again.status, message: again.body.message }, failed, "single use");
    const l1 = await signIn("same@example.invalid", "first long password");
    assert.equal(l1.status, 200, "password kept");
    assert.equal(l1.body.next, "/choose-company", "verified, no membership: the invite page");

    // 2. Squatter: someone signs up the victim's address first; the victim's re-signup sends a code WITHOUT a
    //    ticket; verifying it (even from the victim's signup browser) clears the squatter's password.
    await doSignup("victim@example.invalid", "squatter password 1");
    await backdate("victim@example.invalid");
    const victimSignup = await doSignup("victim@example.invalid", "victim password 1");
    const cv = lastCode("victim@example.invalid");
    const v1 = await post(verifyCode, "/api/auth/verify-email", { email: "victim@example.invalid", code: cv.code }, { gf_signup: victimSignup.set.gf_signup! });
    assert.equal(v1.status, 200);
    assert.deepEqual(v1.body, { verified: true, setPassword: true, next: null });
    const step = v1.set.gf_setpw!;
    assert.ok(step);
    assert.equal((await signIn("victim@example.invalid", "squatter password 1")).status, 401, "squatter password gone");
    const victim = await base.account.findUniqueOrThrow({ where: { email: "victim@example.invalid" } });
    assert.equal(victim.passwordHash, null);
    // Set-password step: needs the step cookie, a valid password, once.
    assert.deepEqual((await post(setPassword, "/api/auth/verify-email/password", { password: "victim password 2" })).body, { message: STEP_EXPIRED_MESSAGE });
    assert.equal((await post(setPassword, "/api/auth/verify-email/password", { password: "short" }, { gf_setpw: step })).status, 400);
    const forged = await new SignJWT({ typ: "account", accountId: victim.id, sv: victim.sessionVersion }).setProtectedHeader({ alg: "HS256" }).setExpirationTime("5m").sign(resolveAuthSecretBytes());
    assert.equal((await post(setPassword, "/api/auth/verify-email/password", { password: "victim password 2" }, { gf_setpw: forged })).status, 400, "only a `verify` step token");
    const sp = await post(setPassword, "/api/auth/verify-email/password", { password: "victim password 2" }, { gf_setpw: step });
    assert.equal(sp.status, 200);
    assert.equal(sp.body.next, "/login");
    assert.equal(sp.set.gf_setpw, "", "step cookie cleared");
    assert.equal((await post(setPassword, "/api/auth/verify-email/password", { password: "attacker password 3" }, { gf_setpw: step })).status, 400, "step is single use");
    assert.equal((await signIn("victim@example.invalid", "victim password 2")).status, 200);
    assert.ok(await base.accountEvent.findFirst({ where: { accountId: victim.id, type: "password_changed" } }));

    // 3. Another browser (no ticket), not signed in: the password is cleared even for a fresh signup.
    await doSignup("other@example.invalid", "other long password");
    const v3 = await post(verifyCode, "/api/auth/verify-email", { email: "other@example.invalid", code: lastCode("other@example.invalid").code });
    assert.equal(v3.body.setPassword, true);
    assert.equal((await signIn("other@example.invalid", "other long password")).status, 401);

    // 4. Signed in with the password (account session, unverified, no company): owner proven, password kept, the
    //    account session is re-issued with ev=true and the old one revoked.
    await doSignup("signed@example.invalid", "signed long password");
    await backdate("signed@example.invalid");
    const ls = await signIn("signed@example.invalid", "signed long password");
    assert.equal(ls.body.next, "/verify-email");
    const oldToken = ls.set.gf_session!;
    const mw = await middleware(new NextRequest("http://localhost/projects", { headers: { cookie: "gf_session=" + oldToken } }));
    assert.equal(new URL(mw.headers.get("location")!).pathname, "/verify-email");
    const rs = await post(resend, "/api/auth/verify-email/resend", {}, { gf_session: oldToken });
    assert.deepEqual({ status: rs.status, body: rs.body }, { status: 202, body: { message: RESEND_MESSAGE } });
    const row = await base.accountToken.findFirstOrThrow({ where: { email: "signed@example.invalid", usedAt: null, revokedAt: null } });
    assert.equal(row.ticketHash, null, "re-send without this browser's ticket: no ticket on the new row");
    const v4 = await post(verifyCode, "/api/auth/verify-email", { email: "ignored@example.invalid", code: lastCode("signed@example.invalid").code }, { gf_session: oldToken });
    assert.equal(v4.status, 200);
    assert.equal(v4.body.verified, true);
    assert.equal(v4.body.next, "/choose-company");
    const newToken = v4.set.gf_session!;
    assert.ok(newToken && newToken !== oldToken);
    const claims = await verifyAnySessionToken(newToken);
    assert.ok(claims?.typ === "account" && claims.ev === true);
    assert.equal((await get(memberships, "/api/account/memberships", oldToken)).status, 401, "old account session revoked");
    assert.equal((await get(memberships, "/api/account/memberships", newToken)).body.account.emailVerified, true);
    assert.equal((await signIn("signed@example.invalid", "signed long password")).status, 200, "password kept (owner proven)");

    // 5. Migrated staff: unverified account with a membership signs in to the company; verifying keeps the session.
    const staff = await base.account.create({ data: { email: "staff@example.invalid", firstName: "St", surname: "Aff", passwordHash: await hash("staff long password", 4) } });
    await base.user.create({ data: { companyId: "cmp_geofields", email: staff.email, fullName: "St Aff", passwordHash: "legacy-not-a-login", role: "OFFICE", accountId: staff.id } });
    const st = await signIn(staff.email, "staff long password");
    assert.equal(st.body.emailVerified, false);
    const staffToken = st.set.gf_session!;
    assert.equal((await post(resend, "/api/auth/verify-email/resend", {}, { gf_session: staffToken })).status, 202);
    const v5 = await post(verifyCode, "/api/auth/verify-email", { code: lastCode(staff.email).code }, { gf_session: staffToken });
    assert.deepEqual(v5.body, { verified: true, next: null });
    assert.equal(v5.set.gf_session, undefined, "company session untouched");
    assert.equal((await get(listClients, "/api/clients", staffToken)).status, 200);
    assert.ok((await base.account.findUniqueOrThrow({ where: { id: staff.id } })).emailVerifiedAt);

    // 6. Link path: the token names the row; the ticket rule is the same; bad, reused tokens fail alike.
    const s6 = await doSignup("link@example.invalid", "link long password");
    const k6 = lastCode("link@example.invalid").token;
    for (const token of ["x", "A".repeat(43), 42, null]) {
      const r = await post(verifyLink, "/api/auth/verify-email/link", { token }, { gf_signup: s6.set.gf_signup! });
      assert.deepEqual({ status: r.status, message: r.body.message }, failed);
    }
    const v6 = await post(verifyLink, "/api/auth/verify-email/link", { token: k6 }, { gf_signup: s6.set.gf_signup! });
    assert.equal(v6.body.next, "/choose-company", "link, same browser: signed in (F9)");
    assert.ok(v6.set.gf_session);
    assert.equal((await post(verifyLink, "/api/auth/verify-email/link", { token: k6 }, { gf_signup: s6.set.gf_signup! })).status, 400, "link single use");
    assert.equal((await signIn("link@example.invalid", "link long password")).status, 200);
    await doSignup("link2@example.invalid", "link2 long password");
    const v6b = await post(verifyLink, "/api/auth/verify-email/link", { token: lastCode("link2@example.invalid").token });
    assert.equal(v6b.body.setPassword, true, "link from another browser: new password");

    // 7. Re-send: one 202 for unknown, verified and unverified addresses; the ticket carries over only from the browser
    //    that signed up; the code it replaces stops working.
    const s7 = await doSignup("resend@example.invalid", "resend long password");
    const first = lastCode("resend@example.invalid");
    for (const email of ["nobody@example.invalid", "same@example.invalid", "resend@example.invalid", "not an email"]) {
      const r = await post(resend, "/api/auth/verify-email/resend", { email });
      assert.deepEqual({ status: r.status, body: r.body }, { status: 202, body: { message: RESEND_MESSAGE } }, email);
    }
    assert.equal(lastCode("resend@example.invalid").code, first.code, "60 s gap: nothing new sent");
    await backdate("resend@example.invalid");
    await post(resend, "/api/auth/verify-email/resend", { email: "resend@example.invalid" }, { gf_signup: s7.set.gf_signup! });
    const second = lastCode("resend@example.invalid");
    assert.notEqual(second.token, first.token);
    const live = await base.accountToken.findFirstOrThrow({ where: { email: "resend@example.invalid", usedAt: null, revokedAt: null } });
    assert.ok(live.ticketHash, "same browser: ticket carried over");
    assert.equal((await post(verifyLink, "/api/auth/verify-email/link", { token: first.token }, { gf_signup: s7.set.gf_signup! })).status, 400, "replaced code dead");
    const v7 = await post(verifyCode, "/api/auth/verify-email", { email: "resend@example.invalid", code: second.code }, { gf_signup: s7.set.gf_signup! });
    assert.equal(v7.body.next, "/choose-company", "carried ticket keeps the password (and signs in, F9)");
    assert.ok(v7.set.gf_session);
    await backdate("resend@example.invalid");
    await post(resend, "/api/auth/verify-email/resend", { email: "resend@example.invalid" }, { gf_signup: s7.set.gf_signup! });
    assert.equal(lastCode("resend@example.invalid").code, second.code, "verified: nothing sent");

    // 8. Block 7 (Scout F12): another, verified, person is signed in (newToken, "signed@") and someone signs up from an invite in
    //    the same tab. The code page can verify the NEW address (typed email names the account, like the link's token) and
    //    answers like the link does: "/login" (the page turns that into /login?next=/invite or /join). The signed-in session
    //    is untouched; an unverified signed-in account still ignores a typed address (case 4).
    const s8 = await doSignup("other8@example.invalid", "other8 long password");
    const jar8 = { gf_session: newToken, gf_signup: s8.set.gf_signup! };
    const c8 = lastCode("other8@example.invalid");
    const bad8 = await post(verifyCode, "/api/auth/verify-email", { email: "other8@example.invalid", code: wrong(c8.code) }, jar8);
    assert.deepEqual({ status: bad8.status, message: bad8.body.message }, failed, "wrong code");
    for (const email of ["nobody@example.invalid", "not an email", undefined]) {
      const r = await post(verifyCode, "/api/auth/verify-email", email === undefined ? { code: c8.code } : { email, code: c8.code }, jar8);
      assert.equal(r.status, 400, `${email}: refused`);
    }
    assert.equal((await base.account.findUniqueOrThrow({ where: { email: "other8@example.invalid" } })).emailVerifiedAt, null, "still unverified");
    await backdate("other8@example.invalid");
    assert.equal((await post(resend, "/api/auth/verify-email/resend", { email: "other8@example.invalid" }, jar8)).status, 202);
    const c8b = lastCode("other8@example.invalid");
    assert.notEqual(c8b.code, c8.code, "a verified signed-in person can re-send a code to the new address");
    const v8 = await post(verifyCode, "/api/auth/verify-email", { email: " Other8@example.invalid ", code: c8b.code }, jar8);
    assert.deepEqual({ status: v8.status, body: v8.body }, { status: 200, body: { verified: true, next: "/login" } });
    assert.equal(v8.set.gf_session, undefined, "the signed-in person's session is not replaced");
    assert.equal(v8.set.gf_signup, "", "signup ticket cookie cleared");
    assert.ok((await base.account.findUniqueOrThrow({ where: { email: "other8@example.invalid" } })).emailVerifiedAt, "verified");
    assert.equal((await get(memberships, "/api/account/memberships", newToken)).body.account.email, "signed@example.invalid", "still signed in as the first person");
    // The link gives the same answer for the same situation.
    const s8l = await doSignup("other8l@example.invalid", "other8l long password");
    const v8l = await post(verifyLink, "/api/auth/verify-email/link", { token: lastCode("other8l@example.invalid").token }, { gf_session: newToken, gf_signup: s8l.set.gf_signup! });
    assert.deepEqual(v8l.body, v8.body, "code page and email link answer alike");
    // The page: a verified, signed-in person is not sent to /choose-company when the code is for someone else.
    const page = readFileSync("src/app/verify-email/verify-form.tsx", "utf8");
    assert.match(page, /forSomeoneElse/);
    assert.match(page, /if \(forSomeoneElse\) setOtherSignedIn/);
    assert.match(page, /else router\.replace\("\/choose-company"\)/);
    assert.match(page, /MAIL_UNCONFIGURED_VERIFY_MESSAGE/);
    assert.match(page, /mailConfigured/);
    for (const old of [/we emailed/i, /We sent a 6-digit/i, /we sent a new code/i]) {
      assert.ok(!old.test(page), `old mail wording is gone from /verify-email: ${old}`);
    }
    assert.match(readFileSync("src/app/verify-email/page.tsx", "utf8"), /accountMailIsConfigured\(\)/, "the page reads whether mail is configured on the server");

    // When mail is the stub (Wave 1), resend still answers 202 but tells the person to ask an Admin (same body for any address).
    assert.equal(accountMailIsConfigured(), true, "this test's capture mailer counts as configured");
    setAccountMailerForTests(null);
    assert.equal(accountMailIsConfigured(), false);
    const beforeStub = mail.length;
    for (const email of ["nobody-stub@example.invalid", "resend@example.invalid"]) {
      const r = await post(resend, "/api/auth/verify-email/resend", { email });
      assert.deepEqual({ status: r.status, body: r.body }, { status: 202, body: { message: MAIL_UNCONFIGURED_VERIFY_MESSAGE } }, email);
    }
    assert.equal(mail.length, beforeStub, "the stub delivers nothing");
    setAccountMailerForTests({ async send(m) { mail.push(m); } });


    // 9. Block 7 (Sentinel should-fix): no password, no session from the ticket path. The ticket matches and the code is right,
    //    but the account has no password (cleared / taken back), so the answer is /login, never a signed-in session.
    const s9 = await doSignup("nopass9@example.invalid", "nopass9 long password");
    await base.account.update({ where: { email: "nopass9@example.invalid" }, data: { passwordHash: null } });
    const v9 = await post(verifyCode, "/api/auth/verify-email", { email: "nopass9@example.invalid", code: lastCode("nopass9@example.invalid").code }, { gf_signup: s9.set.gf_signup! });
    assert.deepEqual({ status: v9.status, body: v9.body }, { status: 200, body: { verified: true, next: "/login" } });
    assert.equal(v9.set.gf_session, undefined, "no session without a password");
    assert.ok((await base.account.findUniqueOrThrow({ where: { email: "nopass9@example.invalid" } })).emailVerifiedAt, "the address is still verified");
    const s9b = await doSignup("pass9@example.invalid", "pass9 long password");
    const v9b = await post(verifyCode, "/api/auth/verify-email", { email: "pass9@example.invalid", code: lastCode("pass9@example.invalid").code }, { gf_signup: s9b.set.gf_signup! });
    assert.ok(v9b.set.gf_session, "with a password the same path still signs in (F9)");

    console.log("verify email passed: code and link (button POST) paths; signup ticket or a password session keeps the password, anything else clears it and asks for a new one once (verify step cookie, 10 min); squatter's password cleared; account session re-issued with ev, old one revoked; company session carries on; one 400 for every failure, one 202 for every re-send; ticket carries over only from the signup browser; a verified signed-in person can verify another address by code and gets the link's answer (/login), F12");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
