// Multi-company 2FA (spec 3.1/3.2, section 10 items 4-5): enrollment-only sessions, real authenticator enrolment and
// recovery codes through the routes, the login challenge, role raise, Google sessions, and the middleware typ gate.
// TOTP codes are computed from the enrolled secret inside the test, as an authenticator app would. Local
// disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { NextRequest, type NextResponse } from "next/server";

import { GET as twoFactorStatus } from "../src/app/api/account/2fa/route";
import { POST as confirmRoute } from "../src/app/api/account/2fa/confirm/route";
import { POST as disableRoute } from "../src/app/api/account/2fa/disable/route";
import { POST as enrollRoute } from "../src/app/api/account/2fa/enroll/route";
import { POST as regenerateRoute } from "../src/app/api/account/2fa/recovery-codes/route";
import { POST as secondFactor } from "../src/app/api/auth/2fa/route";
import { POST as login } from "../src/app/api/auth/login/route";
import { GET as getSession } from "../src/app/api/auth/session/route";
import { GET as listClients } from "../src/app/api/clients/route";
import { GET as listEmployees } from "../src/app/api/employees/route";
import { PUT as updateEmployee } from "../src/app/api/employees/[employeeId]/route";
import { totpCode } from "../src/lib/auth/accounts/totp";
import { layoutSessionRedirect } from "../src/lib/auth/page-gate";
import { getPermissionForPath } from "../src/lib/auth/route-permissions";
import { signTwoFactorChallenge, verifySessionToken } from "../src/lib/auth/session";
import { middleware } from "../src/middleware";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { ensureTestAccount, testSessionToken } from "./lib/mc-session";

const A = "cmp_geofields";

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  delete process.env.REQUIRE_TOTP_FOR_GOOGLE_ADMINS;
  const base = new PrismaClient();
  try {
    assert.equal(await base.user.count(), 0, "start with an empty disposable database");
    const mk = (tag: string, role: "ADMIN" | "MANAGER" | "OFFICE") =>
      base.user.create({ data: { companyId: A, email: `${tag}@example.invalid`, fullName: `User ${tag}`, passwordHash: "synthetic-not-a-login", role } });
    const [admin, manager, office, raised] = await Promise.all([mk("tfa-admin", "ADMIN"), mk("tfa-manager", "MANAGER"), mk("tfa-office", "OFFICE"), mk("tfa-raised", "OFFICE")]);
    const req = (path: string, token: string | null, body?: unknown, method?: string) => new NextRequest("http://localhost" + path, {
      method: method ?? (body === undefined ? "GET" : "POST"),
      headers: { ...(token ? { cookie: "gf_session=" + token } : {}), "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const json = async (res: Response | Promise<Response>) => { const r = await res; return { status: r.status, body: await r.json() as Record<string, any>, cookie: (r as NextResponse).cookies?.get("gf_session")?.value }; }; // eslint-disable-line @typescript-eslint/no-explicit-any

    // 1. Enrollment-only: Admin and Manager password sessions without an authenticator.
    for (const m of [admin, manager]) {
      const t = await testSessionToken(m.id, { enrol: false });
      const clients = await json(listClients(req("/api/clients", t)));
      assert.equal(clients.status, 403, `${m.role}: tenant route refused`);
      assert.equal(clients.body.code, "2FA_ENROLLMENT_REQUIRED");
      assert.equal((await json(listEmployees(req("/api/employees", t)))).status, 403);
      const session = await json(getSession(req("/api/auth/session", t)));
      assert.equal(session.status, 200, "session endpoint still answers");
      assert.equal(session.body.needs2faEnrollment, true);
      const st = await json(twoFactorStatus(req("/api/account/2fa", t)));
      assert.deepEqual(st.body, { enrolled: false, required: true, recoveryCodesRemaining: 0, enrollmentRequired: true });
    }
    const officeToken = await testSessionToken(office.id);
    assert.equal((await json(listClients(req("/api/clients", officeToken)))).status, 200, "Office needs no authenticator");
    assert.equal((await json(getSession(req("/api/auth/session", officeToken)))).body.needs2faEnrollment, false);
    // Pages: enrollment-only goes to the setup page from anywhere, and renders the setup page itself.
    assert.equal(layoutSessionRedirect({ hasToken: true, active: false, enrollmentOnly: true, protectedPath: "/projects?x=1" }), "/account/security");
    assert.equal(layoutSessionRedirect({ hasToken: true, active: false, enrollmentOnly: true, protectedPath: "/account/security" }), null);
    assert.equal(getPermissionForPath("/account/security"), null, "any role may open its own security page");

    // 2. Google sessions: required by default (Jason 10:58 PM), off only with REQUIRE_TOTP_FOR_GOOGLE_ADMINS=false.
    const google = await testSessionToken(admin.id, { enrol: false, amr: ["google"] });
    assert.equal((await json(listClients(req("/api/clients", google)))).status, 403, "Google Admin without TOTP: enrollment-only");
    process.env.REQUIRE_TOTP_FOR_GOOGLE_ADMINS = "false";
    assert.equal((await json(listClients(req("/api/clients", google)))).status, 200, "flag explicitly off");
    delete process.env.REQUIRE_TOTP_FOR_GOOGLE_ADMINS;

    // 3. Enrolment through the routes.
    const before = await testSessionToken(admin.id, { enrol: false });
    const other = await testSessionToken(admin.id, { enrol: false }); // a second (e.g. stolen) pre-2FA cookie
    const started = await json(enrollRoute(req("/api/account/2fa/enroll", before, {})));
    assert.equal(started.status, 200);
    const { ticket, secret, otpauthUri } = started.body as { ticket: string; secret: string; otpauthUri: string };
    assert.match(secret, /^[A-Z2-7]{32}$/);
    assert.ok(otpauthUri.startsWith("otpauth://totp/"));
    assert.equal((await base.account.findFirstOrThrow({ where: { memberships: { some: { id: admin.id } } } })).totpEnrolledAt, null, "nothing stored before confirm");
    assert.equal((await json(confirmRoute(req("/api/account/2fa/confirm", before, { ticket, code: "000000" })))).status, 400, "wrong code");
    assert.equal((await json(confirmRoute(req("/api/account/2fa/confirm", before, { ticket: ticket + "x", code: totpCode(secret) })))).status, 400, "bad ticket");
    const done = await json(confirmRoute(req("/api/account/2fa/confirm", before, { ticket, code: totpCode(secret) })));
    assert.equal(done.status, 200);
    assert.equal((done.body.recoveryCodes as string[]).length, 10);
    assert.ok(done.cookie, "a fresh session for this browser");
    assert.deepEqual((await verifySessionToken(done.cookie!))!.amr, ["pwd", "totp"]);
    assert.equal((await json(getSession(req("/api/auth/session", before)))).status, 401, "the pre-2FA session ends (sv bump)");
    assert.equal((await json(getSession(req("/api/auth/session", other)))).status, 401, "every other session of the person ends too");
    assert.equal((await json(listClients(req("/api/clients", done.cookie!)))).status, 200, "full access after enrolment");
    // Sentinel must-fix 2: an enrolled Admin's session that never passed the code is refused (password or Google).
    for (const amr of [["pwd"], ["google"]] as const) {
      const noCode = await testSessionToken(admin.id, { amr: [...amr] });
      assert.equal((await json(listClients(req("/api/clients", noCode)))).status, 401, `enrolled Admin, amr ${amr}: refused`);
      assert.equal((await json(getSession(req("/api/auth/session", noCode)))).status, 401, `enrolled Admin, amr ${amr}: no session`);
    }
    process.env.REQUIRE_TOTP_FOR_GOOGLE_ADMINS = "false";
    assert.equal((await json(listClients(req("/api/clients", await testSessionToken(admin.id, { amr: ["google"] }))))).status, 200, "flag exactly false: Google exempt");
    assert.equal((await json(listClients(req("/api/clients", await testSessionToken(admin.id, { amr: ["pwd"] }))))).status, 401, "flag false never exempts password");
    delete process.env.REQUIRE_TOTP_FOR_GOOGLE_ADMINS;
    assert.equal((await json(enrollRoute(req("/api/account/2fa/enroll", done.cookie!, {})))).status, 409, "already enrolled");
    const accountId = (await verifySessionToken(done.cookie!))!.accountId;
    const rewind = () => base.account.update({ where: { id: accountId }, data: { totpLastStep: null } }); // stands in for the next 30 s window

    // 4. Login with the authenticator: password -> challenge (no cookie) -> code -> session.
    await base.account.update({ where: { id: accountId }, data: { passwordHash: await hash("tfa-admin-pass", 4) } });
    const loginAs = (email: string, password: string) => json(login(new Request("http://localhost/api/auth/login", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ companyCode: "geofields", email, password })
    })));
    const step1 = await loginAs(admin.email, "tfa-admin-pass");
    assert.equal(step1.status, 200);
    assert.equal(step1.body.step, "2fa");
    assert.equal(step1.cookie, undefined, "no cookie before the second factor");
    assert.equal((await loginAs(admin.email, "wrong-password")).status, 401);
    // Each check signs in again for its own challenge (a challenge allows only a few attempts once throttled).
    const step2 = async (code: string, challenge?: string) => json(secondFactor(new Request("http://localhost/api/auth/2fa", {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ challenge: challenge ?? (await loginAs(admin.email, "tfa-admin-pass")).body.challenge, code })
    })));
    assert.equal((await step2("000000")).status, 401, "wrong code");
    assert.equal((await step2(totpCode(secret), "not-a-challenge")).status, 401, "bad challenge");
    assert.equal((await step2(totpCode(secret), done.cookie!)).status, 401, "a session token is not a challenge");
    const forged = await signTwoFactorChallenge({ accountId, membershipId: office.id, challengeId: "x" });
    await ensureTestAccount(office.id);
    assert.equal((await step2(totpCode(secret), forged)).status, 401, "challenge naming another person's membership");
    await rewind();
    const once = (await loginAs(admin.email, "tfa-admin-pass")).body.challenge as string;
    const ok = await step2(totpCode(secret), once);
    assert.equal(ok.status, 200);
    await rewind();
    assert.equal((await step2(totpCode(secret), once)).status, 401, "a challenge signs in once (Sentinel finding 6)");
    assert.ok(ok.cookie);
    assert.deepEqual((await verifySessionToken(ok.cookie!))!.amr, ["pwd", "totp"]);
    assert.equal((await step2(totpCode(secret))).status, 401, "a TOTP step is single use");
    // A recovery code works once and ends the person's other sessions.
    const recovery = (done.body.recoveryCodes as string[])[0];
    const viaRecovery = await step2(recovery);
    assert.equal(viaRecovery.status, 200);
    assert.equal(viaRecovery.body.usedRecoveryCode, true);
    assert.equal((await json(getSession(req("/api/auth/session", ok.cookie!)))).status, 401, "recovery-code use bumps sv");
    assert.equal((await step2(recovery)).status, 401, "recovery code is single use");
    let current = viaRecovery.cookie!;
    assert.equal((await json(twoFactorStatus(req("/api/account/2fa", current)))).body.recoveryCodesRemaining, 9);

    // 5. Regenerate recovery codes (current TOTP needed) and disable (refused for an Admin).
    assert.equal((await json(regenerateRoute(req("/api/account/2fa/recovery-codes", current, { code: "000000" })))).status, 400);
    assert.equal((await json(regenerateRoute(req("/api/account/2fa/recovery-codes", current, { code: recovery })))).status, 400, "recovery code is not re-auth");
    await rewind();
    const regen = await json(regenerateRoute(req("/api/account/2fa/recovery-codes", current, { code: totpCode(secret) })));
    assert.equal(regen.status, 200);
    assert.equal((regen.body.recoveryCodes as string[]).length, 10);
    assert.equal((await json(getSession(req("/api/auth/session", current)))).status, 401, "old cookie ends");
    current = regen.cookie!;
    assert.equal((await step2((done.body.recoveryCodes as string[])[1])).status, 401, "old recovery codes are gone");
    await rewind();
    const refused = await json(disableRoute(req("/api/account/2fa/disable", current, { code: totpCode(secret) })));
    assert.equal(refused.status, 409, "Admins must keep it");
    // As Office only, the same person may turn it off (and nothing else changes).
    await base.user.update({ where: { id: admin.id }, data: { role: "OFFICE", sessionVersion: { increment: 1 } } });
    const asOffice = await testSessionToken(admin.id);
    await rewind();
    const off = await json(disableRoute(req("/api/account/2fa/disable", asOffice, { code: totpCode(secret) })));
    assert.equal(off.status, 200);
    assert.equal((await base.account.findUniqueOrThrow({ where: { id: accountId } })).totpEnrolledAt, null);
    assert.equal(await base.accountRecoveryCode.count({ where: { accountId } }), 0);
    assert.equal((await json(getSession(req("/api/auth/session", off.cookie!)))).status, 200, "re-issued session works");
    // Back to Admin without an authenticator: the next request is enrollment-only again, no grace period.
    await base.user.update({ where: { id: admin.id }, data: { role: "ADMIN", sessionVersion: { increment: 1 } } });
    const again = await testSessionToken(admin.id, { enrol: false });
    assert.equal((await json(listClients(req("/api/clients", again)))).status, 403);
    const pwdOnly = await loginAs(admin.email, "tfa-admin-pass");
    assert.equal(pwdOnly.status, 200);
    assert.equal(pwdOnly.body.needs2faEnrollment, true, "login tells the browser to set up the authenticator");
    assert.ok(pwdOnly.cookie);

    // 6. Role raise through the employees route: the raised person's next request needs enrolment.
    const managerToken = await testSessionToken(manager.id); // enrols the Manager through the routes
    assert.equal((await json(listClients(req("/api/clients", managerToken)))).status, 200);
    const adminToken = await testSessionToken(admin.id); // enrols the Admin again
    const raisedBefore = await testSessionToken(raised.id);
    assert.equal((await json(listClients(req("/api/clients", raisedBefore)))).status, 200);
    const put = await json(updateEmployee(req(`/api/employees/${raised.id}`, adminToken, { fullName: raised.fullName, email: raised.email, role: "MANAGER" }, "PUT"), { params: Promise.resolve({ employeeId: raised.id }) }));
    assert.equal(put.status, 200);
    assert.equal((await json(listClients(req("/api/clients", raisedBefore)))).status, 401, "role change ends the old session (msv)");
    const raisedAfter = await testSessionToken(raised.id, { enrol: false });
    assert.equal((await json(listClients(req("/api/clients", raisedAfter)))).body.code, "2FA_ENROLLMENT_REQUIRED");

    // 7. Middleware typ gate: a challenge is never a cookie.
    const challengeCookie = await signTwoFactorChallenge({ accountId, membershipId: admin.id, challengeId: "y" });
    const mwApi = await middleware(new NextRequest("http://localhost/api/clients", { headers: { cookie: "gf_session=" + challengeCookie } }));
    assert.equal(mwApi.status, 401);
    const mwPage = await middleware(new NextRequest("http://localhost/projects", { headers: { cookie: "gf_session=" + challengeCookie } }));
    assert.equal(mwPage.status, 307);
    assert.ok((mwPage.headers.get("location") ?? "").includes("/login"));
    const mwGood = await middleware(new NextRequest("http://localhost/account/security", { headers: { cookie: "gf_session=" + again } }));
    assert.equal(mwGood.status, 200, "setup page passes the middleware for any session");

    console.log("two-factor passed: Admin/Manager enrollment-only (403 2FA_ENROLLMENT_REQUIRED, pages to /account/security), Google too by default; enrol/confirm/regenerate/disable through the routes with sv bumps and re-issued sessions; login challenge + TOTP or single-use recovery code; role raise forces enrolment; challenge is never a cookie");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
