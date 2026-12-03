// Account-based login (spec 3.1 / 3.2, section 10 item 5 block 1): email + password on the personal Account, no
// company code; the company is chosen after the password (and the second factor): one usable membership -> it; the
// last one used; else the picker (`account` session); none -> "ask for an invite"; unverified email without a
// membership -> /verify-email. Switching, logout of an account session, the Edge typ gate, and the account token
// never reaching tenant routes. Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { SignJWT } from "jose";
import { NextRequest, type NextResponse } from "next/server";

import { GET as memberships } from "../src/app/api/account/memberships/route";
import { POST as switchRoute } from "../src/app/api/account/switch/route";
import { POST as secondFactor } from "../src/app/api/auth/2fa/route";
import { POST as login } from "../src/app/api/auth/login/route";
import { POST as logout } from "../src/app/api/auth/logout/route";
import { GET as getSession } from "../src/app/api/auth/session/route";
import { GET as listClients } from "../src/app/api/clients/route";
import { totpCode } from "../src/lib/auth/accounts/totp";
import { resolveAuthSecretBytes } from "../src/lib/auth/secret";
import { verifyAnySessionToken, verifyTwoFactorChallenge } from "../src/lib/auth/session";
import { middleware } from "../src/middleware";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { testSessionToken, testTotpSecret } from "./lib/mc-session";

const A = "cmp_geofields";
const B = "cmp_mc_login_b";
const PW = "pw-login-account-1";

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const base = new PrismaClient();
  try {
    assert.equal(await base.user.count(), 0, "start with an empty disposable database");
    await base.$executeRawUnsafe(`INSERT INTO "Company" (id, name, code, status, "blobPrefix", "updatedAt") VALUES ($1, 'MC Login B', 'mc-login-b', 'ACTIVE', 'c/' || $1 || '/', now())`, B);
    const pwHash = await hash(PW, 4);
    let ip = 0;
    const mkAccount = (email: string, verified = true) =>
      base.account.create({ data: { email, firstName: "Test", surname: email.split("@")[0], passwordHash: pwHash, emailVerifiedAt: verified ? new Date() : null } });
    const mkMember = (companyId: string, accountId: string, email: string, role: "OFFICE" | "FIELD" | "ADMIN" = "OFFICE") =>
      base.user.create({ data: { companyId, email, fullName: `Member ${email}`, passwordHash: "legacy-not-a-login", role, accountId } });
    const call = async (res: Response | Promise<Response>) => {
      const r = await res;
      return { status: r.status, body: (await r.json()) as Record<string, any>, cookie: (r as NextResponse).cookies?.get("gf_session")?.value }; // eslint-disable-line @typescript-eslint/no-explicit-any
    };
    const signIn = (email: string, password = PW) => call(login(new Request("http://localhost/api/auth/login", {
      method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `192.0.2.${++ip}` }, body: JSON.stringify({ email, password })
    })));
    const req = (path: string, token: string, body?: unknown) => new NextRequest("http://localhost" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { cookie: "gf_session=" + token, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });

    // 1. One usable membership: straight into that company; no company code anywhere.
    const solo = await mkAccount("solo@example.invalid");
    const soloM = await mkMember(A, solo.id, solo.email);
    const s1 = await signIn("  SOLO@example.invalid ");
    assert.equal(s1.status, 200);
    assert.equal(s1.body.user.id, soloM.id);
    assert.equal(s1.body.next, null);
    const soloSession = await verifyAnySessionToken(s1.cookie!);
    assert.ok(soloSession?.typ === "session" && soloSession.companyId === A);
    assert.equal((await call(listClients(req("/api/clients", s1.cookie!)))).status, 200);
    assert.equal((await base.account.findUniqueOrThrow({ where: { id: solo.id } })).lastMembershipId, soloM.id, "remembered");
    assert.ok(await base.accountEvent.findFirst({ where: { accountId: solo.id, type: "login" } }), "AccountEvent login");
    const companyCodeIgnored = await call(login(new Request("http://localhost/api/auth/login", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ companyCode: "mc-login-b", email: solo.email, password: PW })
    })));
    assert.equal(companyCodeIgnored.body.user.id, soloM.id, "a company code in the body changes nothing");

    // 2. No membership: an `account` session and "ask your Admin for an invite" (verified) or /verify-email.
    const lonely = await mkAccount("lonely@example.invalid");
    const l1 = await signIn(lonely.email);
    assert.equal(l1.status, 200);
    assert.equal(l1.body.user, null);
    assert.equal(l1.body.next, "/choose-company");
    const lonelyToken = l1.cookie!;
    const claims = await verifyAnySessionToken(lonelyToken);
    assert.ok(claims?.typ === "account" && claims.ev === true && !("companyId" in claims));
    const ms = await call(memberships(req("/api/account/memberships", lonelyToken)));
    assert.equal(ms.status, 200);
    assert.deepEqual(ms.body.memberships, []);
    assert.equal(ms.body.currentMembershipId, null);
    assert.equal((await call(listClients(req("/api/clients", lonelyToken)))).status, 401, "an account session never reaches a tenant route");
    assert.equal((await call(getSession(req("/api/auth/session", lonelyToken)))).status, 401, "no company session");
    const mwPage = await middleware(new NextRequest("http://localhost/projects", { headers: { cookie: "gf_session=" + lonelyToken } }));
    assert.equal(mwPage.status, 307);
    assert.equal(new URL(mwPage.headers.get("location")!).pathname, "/choose-company");
    assert.equal((await middleware(new NextRequest("http://localhost/api/clients", { headers: { cookie: "gf_session=" + lonelyToken } }))).status, 401);
    assert.notEqual((await middleware(new NextRequest("http://localhost/api/account/memberships", { headers: { cookie: "gf_session=" + lonelyToken } }))).status, 401, "account API passes the Edge gate");
    assert.notEqual((await middleware(new NextRequest("http://localhost/choose-company", { headers: { cookie: "gf_session=" + lonelyToken } }))).status, 307, "picker page is open");

    const fresh = await mkAccount("fresh@example.invalid", false);
    const f1 = await signIn(fresh.email);
    assert.equal(f1.body.next, "/verify-email", "unverified and no membership: only email verification");
    const fClaims = await verifyAnySessionToken(f1.cookie!);
    assert.ok(fClaims?.typ === "account" && fClaims.ev === false);
    const mwVerify = await middleware(new NextRequest("http://localhost/", { headers: { cookie: "gf_session=" + f1.cookie! } }));
    assert.equal(new URL(mwVerify.headers.get("location")!).pathname, "/verify-email");
    // Migrated staff (spec section 5): an unverified account keeps its existing membership working.
    const migrated = await mkAccount("migrated@example.invalid", false);
    const migratedM = await mkMember(A, migrated.id, migrated.email);
    const g1 = await signIn(migrated.email);
    assert.equal(g1.body.user.id, migratedM.id);
    assert.equal(g1.body.emailVerified, false);

    // 3. Two memberships: the picker, then /api/account/switch; the last one used wins the next time.
    const multi = await mkAccount("multi@example.invalid");
    const mA = await mkMember(A, multi.id, multi.email, "OFFICE");
    const mB = await mkMember(B, multi.id, multi.email, "FIELD");
    const p1 = await signIn(multi.email);
    assert.equal(p1.body.next, "/choose-company");
    const listed = await call(memberships(req("/api/account/memberships", p1.cookie!)));
    assert.deepEqual(listed.body.memberships.map((m: { id: string; available: boolean }) => [m.id, m.available]).sort(), [[mA.id, true], [mB.id, true]].sort());
    assert.equal((await call(switchRoute(req("/api/account/switch", p1.cookie!, { membershipId: soloM.id })))).status, 404, "another person's membership");
    assert.equal((await call(switchRoute(req("/api/account/switch", p1.cookie!, { membershipId: "nope" })))).status, 404);
    assert.equal((await call(switchRoute(req("/api/account/switch", p1.cookie!, { membershipId: 42 })))).status, 404);
    const intoB = await call(switchRoute(req("/api/account/switch", p1.cookie!, { membershipId: mB.id })));
    assert.equal(intoB.status, 200);
    assert.equal(intoB.body.user.id, mB.id);
    assert.equal((await call(memberships(req("/api/account/memberships", p1.cookie!)))).status, 401, "the picker session dies at the switch");
    const bClaims = await verifyAnySessionToken(intoB.cookie!);
    assert.ok(bClaims?.typ === "session" && bClaims.companyId === B);
    assert.equal((await call(memberships(req("/api/account/memberships", intoB.cookie!)))).body.currentMembershipId, mB.id);
    const intoA = await call(switchRoute(req("/api/account/switch", intoB.cookie!, { membershipId: mA.id })));
    assert.equal(intoA.status, 200);
    assert.equal((await call(listClients(req("/api/clients", intoB.cookie!)))).status, 401, "the old company session dies at once");
    assert.equal((await call(listClients(req("/api/clients", intoA.cookie!)))).status, 200);
    assert.equal((await signIn(multi.email)).body.user.id, mA.id, "last membership used");
    assert.ok(await base.accountEvent.findFirst({ where: { accountId: multi.id, type: "switch" } }));
    // Unusable targets: deactivated, pending, non-ACTIVE company.
    await base.user.update({ where: { id: mB.id }, data: { isActive: false, sessionVersion: { increment: 1 } } });
    assert.equal((await call(switchRoute(req("/api/account/switch", intoA.cookie!, { membershipId: mB.id })))).status, 404, "deactivated");
    await base.user.update({ where: { id: mB.id }, data: { isActive: true, status: "PENDING", sessionVersion: { increment: 1 } } });
    assert.equal((await call(switchRoute(req("/api/account/switch", intoA.cookie!, { membershipId: mB.id })))).status, 404, "pending");
    await base.user.update({ where: { id: mB.id }, data: { status: "ACTIVE", sessionVersion: { increment: 1 } } });
    await base.company.update({ where: { id: B }, data: { status: "SUSPENDED" } });
    assert.equal((await call(switchRoute(req("/api/account/switch", intoA.cookie!, { membershipId: mB.id })))).status, 404, "company not ACTIVE");
    await base.account.update({ where: { id: multi.id }, data: { lastMembershipId: null } });
    assert.equal((await signIn(multi.email)).body.user.id, mA.id, "only one enterable company left: straight in");
    await base.company.update({ where: { id: B }, data: { status: "ACTIVE" } });

    // 4. Authenticator: challenge names the account only; the company is chosen after the code.
    const admin = await base.user.create({ data: { companyId: A, email: "login-admin@example.invalid", fullName: "Login Admin", passwordHash: "legacy-not-a-login", role: "ADMIN" } });
    const adminToken = await testSessionToken(admin.id); // enrols through the real routes
    const adminAccount = (await verifyAnySessionToken(adminToken))!.accountId;
    await base.account.update({ where: { id: adminAccount }, data: { passwordHash: pwHash } });
    const c1 = await signIn(admin.email);
    assert.equal(c1.body.step, "2fa");
    assert.equal(c1.cookie, undefined);
    const challenge = await verifyTwoFactorChallenge(c1.body.challenge);
    assert.ok(challenge && challenge.accountId === adminAccount);
    assert.ok(!("membershipId" in (challenge as object)), "no company in the challenge");
    await base.account.update({ where: { id: adminAccount }, data: { totpLastStep: null } });
    const c2 = await call(secondFactor(new Request("http://localhost/api/auth/2fa", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ challenge: c1.body.challenge, code: totpCode(testTotpSecret(adminAccount)!) })
    })));
    assert.equal(c2.status, 200);
    assert.equal(c2.body.user.id, admin.id);
    assert.deepEqual((await verifyAnySessionToken(c2.cookie!))!.amr, ["pwd", "totp"]);
    assert.equal((await call(listClients(req("/api/clients", c2.cookie!)))).status, 200);
    // An unenrolled Admin: session + authenticator setup next.
    const admin2 = await mkAccount("admin2@example.invalid");
    await mkMember(A, admin2.id, admin2.email, "ADMIN");
    const e1 = await signIn(admin2.email);
    assert.equal(e1.body.needs2faEnrollment, true);
    assert.equal(e1.body.next, "/account/security");

    // 5. Failures: one 401 and message.
    const generic = { status: 401, message: "Invalid email or password." };
    for (const [email, password, label] of [["solo@example.invalid", "wrong-password", "wrong password"], ["nobody@example.invalid", PW, "unknown"], ["x", PW, "malformed"]] as const) {
      const r = await signIn(email, password);
      assert.deepEqual({ status: r.status, message: r.body.message }, generic, label);
    }
    assert.equal((await call(login(new Request("http://localhost/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })))).status, 400);

    // 6. Logout revokes the account session row; forged account tokens are refused.
    const out = await logout(req("/api/auth/logout", lonelyToken, {}));
    assert.equal(out.status, 200);
    assert.equal((await call(memberships(req("/api/account/memberships", lonelyToken)))).status, 401, "account session revoked by logout");
    const raw = (c: Record<string, unknown>) => new SignJWT(c).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("1h").sign(resolveAuthSecretBytes());
    const l2 = (await signIn(lonely.email)).cookie!;
    const good = (await verifyAnySessionToken(l2))!;
    assert.equal((await call(memberships(req("/api/account/memberships", await raw({ ...good }))))).status, 200, "control: same claims by hand");
    assert.equal((await call(memberships(req("/api/account/memberships", await raw({ ...good, companyId: A }))))).status, 401, "account token with company claims");
    assert.equal((await call(memberships(req("/api/account/memberships", await raw({ ...good, sv: good.sv + 1 }))))).status, 401, "sv mismatch");
    assert.equal((await call(memberships(req("/api/account/memberships", await raw({ ...good, jti: soloSession!.jti }))))).status, 401, "another session's jti");
    await base.account.update({ where: { id: lonely.id }, data: { disabledAt: new Date() } });
    assert.equal((await call(memberships(req("/api/account/memberships", l2)))).status, 401, "disabled account");

    console.log("login account passed: email + password, no company code; one membership -> in, last used, picker (account session) and switch (old session dies), none -> invite page, unverified without membership -> /verify-email, migrated unverified staff keep their membership; 2FA challenge names the account only; account sessions never reach tenant routes; Edge typ gate; logout revokes; forged account tokens refused");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
