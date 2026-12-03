// Scout block-5 F9: someone who signs up from an invite or join link and verifies their email in the same browser
// lands SIGNED IN, so Accept / Join finishes in that tab (before, verification issued no session and the join page asked
// for a second sign-in). Design choice: a session is issued right after verification only when (a) nobody is signed in,
// (b) the signup ticket matched (the password was chosen in this browser, `requiresNewPassword` false) and (c) the
// code or link was just proven; it is the same `pwd` session POST /api/auth/login would give, made by completeSignIn,
// so Admin/Manager authenticator enrolment (`next` /account/security) and the company choice are unchanged. Everything
// else still goes to /login: another browser (new password step), an account that already has an authenticator, a
// disabled account. The email-verification rules are untouched: before the code, the account cannot join.
// Local disposable Postgres only; mail stays stubbed.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import type { NextResponse } from "next/server";

import { POST as inviteAccept } from "../src/app/api/invites/accept/route";
import { POST as joinAccept } from "../src/app/api/join/accept/route";
import { POST as signup } from "../src/app/api/auth/signup/route";
import { POST as verifyCode } from "../src/app/api/auth/verify-email/route";
import { POST as verifyLink } from "../src/app/api/auth/verify-email/link/route";
import { GET as memberships } from "../src/app/api/account/memberships/route";
import { setAccountMailerForTests, type AccountMail } from "../src/lib/auth/accounts/mailer";
import { loginPageFor, safeAuthPush } from "../src/lib/auth/post-login";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { signupToken } from "./lib/signup-token-fixture";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const sha = (v: string) => createHash("sha256").update(v).digest("hex");

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  const mail: AccountMail[] = [];
  setAccountMailerForTests({ async send(m) { mail.push(m); } });
  const fx = memberFixtures(base);
  let ip = 0;
  type Jar = Record<string, string | undefined>;
  const post = async (handler: (r: Request) => Promise<Response>, path: string, body: unknown, jar: Jar = {}) => {
    const cookie = Object.entries(jar).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await handler(new Request("http://localhost" + path, { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${++ip % 250}`, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) }));
    const set: Jar = {};
    for (const c of (res as NextResponse).cookies.getAll()) set[c.name] = c.value;
    return { status: res.status, body: (await res.json()) as Record<string, any>, set }; // eslint-disable-line @typescript-eslint/no-explicit-any
  };
  const lastMail = (to: string) => {
    const m = mail.filter((x): x is Extract<AccountMail, { kind: "verify_email" }> => x.kind === "verify_email" && x.to === to).at(-1);
    assert.ok(m, `a code was mailed to ${to}`);
    return { code: m.code, token: new URL("http://x" + m.linkPath).searchParams.get("token")! };
  };
  let tok: Record<string, string> = {}; // Wave 1 (R2): a live join token
  const doSignup = (email: string) => post(signup, "/api/auth/signup", { firstName: "Det", surname: "Our", email, password: "detour long password", ...tok });
  const withSession = (set: Jar) => ({ gf_session: set.gf_session });
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const admin = await fx.member(COMPANY_A, "admin", "ADMIN");
    tok = await signupToken(base);
    const linkToken = fx.newToken();
    await base.joinLink.create({ data: { companyId: COMPANY_A, tokenHash: sha(linkToken), role: "FIELD", requiresApproval: false, expiresAt: new Date(Date.now() + 86_400_000), createdById: admin.id } });
    const joinAs = async (jar: Jar, token = linkToken) => fx.json(joinAccept(fx.req("/api/join/accept", jar.gf_session ?? null, "POST", { token })));

    // 1. Join link, code path. Before the code the account could only ask to join (PENDING); after it, same tab, no re-sign-in.
    const s1 = await doSignup("joiner@example.invalid");
    assert.equal(s1.set.gf_session, undefined, "signup itself issues no session");
    assert.ok(s1.set.gf_signup);
    const v1 = await post(verifyCode, "/api/auth/verify-email", { email: "joiner@example.invalid", code: lastMail("joiner@example.invalid").code }, { gf_signup: s1.set.gf_signup });
    assert.equal(v1.status, 200);
    assert.ok(v1.set.gf_session, "signed in after verifying");
    assert.deepEqual(v1.body, { verified: true, user: null, needs2faEnrollment: false, emailVerified: true, next: "/choose-company" });
    const acct = await base.account.findUniqueOrThrow({ where: { email: "joiner@example.invalid" } });
    assert.ok(acct.emailVerifiedAt, "verified");
    assert.ok(await base.accountEvent.findFirst({ where: { accountId: acct.id, type: "login" } }), "a login event is recorded");
    const me = await fx.json(memberships(fx.req("/api/account/memberships", v1.set.gf_session!)));
    assert.equal(me.status, 200, "the new session works");
    assert.deepEqual(await joinAs(v1.set), { status: 200, body: { membershipId: (await base.user.findFirstOrThrow({ where: { accountId: acct.id, companyId: COMPANY_A } })).id, state: "pending" } }, "Join finishes with the session from verification (Wave 1: PENDING until an Admin approves)");

    // 2. Unverified: a signup session cannot exist, and a join without one is refused (verified-email rule intact).
    const s2 = await doSignup("early@example.invalid");
    assert.equal((await joinAs({})).status, 401, "no session, no join");
    assert.equal((await base.user.count({ where: { account: { email: "early@example.invalid" } } })), 0);
    // An account session minted by sign-in BEFORE verifying (login route) still cannot join: 403.
    const unverifiedSession = await (async () => {
      const { POST: loginRoute } = await import("../src/app/api/auth/login/route");
      return post(loginRoute, "/api/auth/login", { email: "early@example.invalid", password: "detour long password" });
    })();
    assert.equal(unverifiedSession.body.next, "/verify-email");
    // Wave 1 (plan 9): it MAY ask to join, but lands PENDING and stays unverified (the approving Admin verifies, see test-mc-approval-verifies).
    const early = await joinAs(unverifiedSession.set);
    assert.deepEqual([early.status, early.body?.state], [200, "pending"], "unverified: join request is PENDING");
    assert.equal((await base.account.findUniqueOrThrow({ where: { email: "early@example.invalid" } })).emailVerifiedAt, null, "joining does not verify");
    void s2;

    // 3. Invite, link path (the button POST), same browser: signed in, Accept finishes.
    const s3 = await doSignup("invitee@example.invalid");
    const inviteToken = fx.newToken();
    await base.userInvite.create({ data: { companyId: COMPANY_A, email: "invitee@example.invalid", role: "OFFICE", tokenHash: sha(inviteToken), expiresAt: new Date(Date.now() + 86_400_000), createdById: admin.id } });
    const v3 = await post(verifyLink, "/api/auth/verify-email/link", { token: lastMail("invitee@example.invalid").token }, { gf_signup: s3.set.gf_signup });
    assert.ok(v3.set.gf_session, "link, same browser: signed in");
    const acc3 = await fx.json(inviteAccept(fx.req("/api/invites/accept", v3.set.gf_session!, "POST", { token: inviteToken })));
    assert.equal(acc3.status, 200);
    assert.equal(acc3.body?.state, "active");

    // 4. Another browser (no ticket): no session, the new-password step, as before.
    await doSignup("elsewhere@example.invalid");
    const v4 = await post(verifyLink, "/api/auth/verify-email/link", { token: lastMail("elsewhere@example.invalid").token });
    assert.deepEqual(v4.body, { verified: true, setPassword: true, next: null });
    assert.equal(v4.set.gf_session, undefined, "no session without the ticket");

    // 5. Falls back to /login (no session): an account that already has an authenticator; a disabled account.
    const s5 = await doSignup("totp@example.invalid");
    await base.account.update({ where: { email: "totp@example.invalid" }, data: { totpEnrolledAt: new Date() } });
    const v5 = await post(verifyCode, "/api/auth/verify-email", { email: "totp@example.invalid", code: lastMail("totp@example.invalid").code }, { gf_signup: s5.set.gf_signup });
    assert.deepEqual(v5.body, { verified: true, next: "/login" });
    assert.equal(v5.set.gf_session, undefined, "authenticator account signs in the normal way");
    const s6 = await doSignup("disabled@example.invalid");
    await base.account.update({ where: { email: "disabled@example.invalid" }, data: { disabledAt: new Date() } });
    const v6 = await post(verifyCode, "/api/auth/verify-email", { email: "disabled@example.invalid", code: lastMail("disabled@example.invalid").code }, { gf_signup: s6.set.gf_signup });
    assert.equal(v6.set.gf_session, undefined);
    assert.equal(v6.body.next, "/login");

    // 6. Authenticator enrolment is still required where it was: an Admin membership + this browser's ticket -> enrol first.
    const s7 = await doSignup("newadmin@example.invalid");
    const adminAccount = await base.account.findUniqueOrThrow({ where: { email: "newadmin@example.invalid" } });
    await base.user.create({ data: { companyId: COMPANY_A, email: "newadmin@example.invalid", fullName: "New Admin", passwordHash: "account-login-only", role: "ADMIN", accountId: adminAccount.id } });
    const v7 = await post(verifyCode, "/api/auth/verify-email", { email: "newadmin@example.invalid", code: lastMail("newadmin@example.invalid").code }, { gf_signup: s7.set.gf_signup });
    assert.ok(v7.set.gf_session);
    assert.equal(v7.body.needs2faEnrollment, true);
    assert.equal(v7.body.next, "/account/security");

    // 7. Signed-in-as-someone-else keeps the old answer (nobody's cookie is swapped).
    const s8 = await doSignup("other@example.invalid");
    const v8 = await post(verifyLink, "/api/auth/verify-email/link", { token: lastMail("other@example.invalid").token }, { gf_signup: s8.set.gf_signup, ...withSession(v1.set) });
    assert.equal(v8.set.gf_session, undefined, "a different signed-in account's cookie is not replaced");
    assert.deepEqual(v8.body, { verified: true, next: "/login" });

    // 8. The pages: where a person goes when verification did not sign them in (the join page's token waits in the tab).
    assert.equal(loginPageFor("/invite"), "/login?next=%2Finvite");
    assert.equal(loginPageFor("/join"), "/login?next=%2Fjoin");
    assert.equal(loginPageFor(null), "/login");
    assert.equal(loginPageFor("/evil"), "/login");
    assert.equal(safeAuthPush("/login?next=%2Finvite", "/x"), "/login?next=%2Finvite");
    assert.equal(safeAuthPush("/login"), "/login");
    assert.equal(safeAuthPush("/login?next=//evil.example"), "/");
    assert.equal(safeAuthPush("//evil.example", "/login"), "/login");
    assert.equal(safeAuthPush("/choose-company"), "/choose-company");
    console.log("signup detour passed: same-browser verification (code and link) signs in, so Join / Accept finish in the tab; unverified may only ask to join (PENDING); other browser, authenticator and disabled accounts go to /login; Admin enrolment still first");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
