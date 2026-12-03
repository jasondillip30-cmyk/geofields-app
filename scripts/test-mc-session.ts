// Multi-company session (spec 3.2, section 10 item 4): the token carries { typ, accountId, companyId, membershipId,
// sv, msv, amr, jti }; every request re-reads the LoginSession row joined to account, membership and company.
// Checks:
// - a valid token works; a token naming another company, another account or another membership is 401;
// - a pre-switch token (no typ/jti/msv) and a 2FA login challenge used as a cookie are 401;
// - a revoked, expired or unknown LoginSession row is 401; logout revokes the row;
// - Account.sessionVersion (sv) and the membership's sessionVersion (msv) are both enforced; a disabled account
//   and a REMOVED membership are 401;
// - role change and deactivation through the employees route bump msv: the old token is 401 (a password field is refused);
// - a non-ACTIVE company: 403 "This company account is not active.", back to normal when ACTIVE again.
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { SignJWT } from "jose";
import { NextRequest } from "next/server";

import { GET as listClients } from "../src/app/api/clients/route";
import { POST as logout } from "../src/app/api/auth/logout/route";
import { GET as getSession } from "../src/app/api/auth/session/route";
import { DELETE as deleteEmployee, PUT as updateEmployee } from "../src/app/api/employees/[employeeId]/route";
import { resolveAuthSecretBytes } from "../src/lib/auth/secret";
import { signSessionClaims, signTwoFactorChallenge, verifySessionToken } from "../src/lib/auth/session";
import type { AuthSession } from "../src/lib/auth/session-types";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { testSessionToken } from "./lib/mc-session";

const A = "cmp_geofields";
const B = "cmp_mc_b";

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    assert.equal(await base.user.count(), 0, "start with an empty disposable database");
    await base.company.create({ data: { id: B, name: "MC Test B", code: "mc-test-b", status: "ACTIVE", blobPrefix: `c/${B}/` } });
    const mk = (companyId: string, tag: string, role: "ADMIN" | "OFFICE") =>
      base.user.create({ data: { companyId, email: `${tag}@example.invalid`, fullName: `User ${tag}`, passwordHash: "synthetic-not-a-login", role } });
    const adminA = await mk(A, "admin-a", "ADMIN");
    const officeA = await mk(A, "office-a", "OFFICE");
    const adminB = await mk(B, "admin-b", "ADMIN");

    const withToken = (path: string, token: string | null, init: { method?: string; body?: unknown } = {}) =>
      new NextRequest("http://localhost" + path, {
        method: init.method ?? "GET",
        headers: { ...(token ? { cookie: "gf_session=" + token } : {}), "content-type": "application/json" },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) })
      });
    const status = async (res: Response | Promise<Response>) => (await res).status;
    const fresh = async (id: string) => base.user.findUniqueOrThrow({ where: { id } });
    const claimsOf = async (token: string) => (await verifySessionToken(token))!;
    const forge = async (token: string, patch: Partial<AuthSession>) => signSessionClaims({ ...(await claimsOf(token)), ...patch });
    const sessionOk = async (token: string) => status(getSession(withToken("/api/auth/session", token)));

    // Valid tokens: the claims name the LoginSession row, the account and the membership.
    const tA = await testSessionToken(adminA.id);
    const cA = await claimsOf(tA);
    assert.equal(cA.typ, "session");
    assert.equal(cA.membershipId, adminA.id);
    assert.equal(cA.userId, adminA.id, "userId stays an alias of membershipId");
    assert.deepEqual(cA.amr, ["pwd", "totp"], "test Admin enrolled 2FA through the real routes");
    const row = await base.loginSession.findUniqueOrThrow({ where: { id: cA.jti } });
    assert.equal(row.accountId, cA.accountId);
    assert.equal(row.membershipId, adminA.id);
    assert.equal(await sessionOk(tA), 200);
    const tB = await testSessionToken(adminB.id);
    assert.equal(await status(listClients(withToken("/api/clients", tB))), 200);

    // Cross-company, cross-account and cross-membership claims on a real row: 401.
    assert.equal(await sessionOk(await forge(tA, { companyId: B })), 401);
    assert.equal(await status(listClients(withToken("/api/clients", await forge(tB, { companyId: A })))), 401);
    assert.equal(await status(listClients(withToken("/api/clients", await forge(tA, { companyId: "cmp_nope" })))), 401);
    const cB = await claimsOf(tB);
    assert.equal(await sessionOk(await forge(tA, { accountId: cB.accountId })), 401, "another account on A's row");
    assert.equal(await sessionOk(await forge(tA, { membershipId: adminB.id, userId: adminB.id })), 401, "another membership on A's row");
    assert.equal(await sessionOk(await forge(tA, { jti: cB.jti })), 401, "B's row with A's claims");
    assert.equal(await sessionOk(await forge(tA, { jti: "no-such-session" })), 401, "unknown row");
    // The token's role is a hint: a FIELD claim on an Admin row still gets the DB role.
    const asField = await getSession(withToken("/api/auth/session", await forge(tA, { role: "FIELD" })));
    assert.equal((await asField.json()).user.role, "ADMIN");

    // Old token shapes: pre-switch (no typ / jti / msv / amr) and a login challenge used as a cookie.
    const legacy = await new SignJWT({ userId: adminA.id, email: adminA.email, name: adminA.fullName, role: adminA.role, companyId: A, sv: 1 })
      .setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("1h").sign(resolveAuthSecretBytes());
    assert.equal(await sessionOk(legacy), 401);
    const challenge = await signTwoFactorChallenge({ accountId: cA.accountId, challengeId: "c1" });
    assert.equal(await sessionOk(challenge), 401, "a 2fa challenge is never a session");
    const raw = (claims: Record<string, unknown>) =>
      new SignJWT(claims).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("1h").sign(resolveAuthSecretBytes());
    assert.equal(await sessionOk(await raw({ ...cA })), 200, "control: same claims, signed by hand");
    assert.equal(await sessionOk(await raw({ ...cA, typ: "account" })), 401, "typ must be session");
    assert.equal(await sessionOk(await raw({ ...cA, typ: undefined })), 401, "typ is required");
    assert.equal(await sessionOk(await forge(tA, { amr: ["sms" as "pwd"] })), 401, "unknown amr");
    const unsignedExp = await new SignJWT({ ...cA }).setProtectedHeader({ alg: "HS256" }).sign(resolveAuthSecretBytes());
    assert.equal(await sessionOk(unsignedExp), 401, "a token without exp");

    // Both counters: a stale or future value is refused.
    assert.equal(await sessionOk(await forge(tA, { sv: cA.sv + 1 })), 401, "sv");
    assert.equal(await sessionOk(await forge(tA, { msv: cA.msv + 1 })), 401, "msv");
    await base.account.update({ where: { id: cA.accountId }, data: { sessionVersion: { increment: 1 } } });
    assert.equal(await sessionOk(tA), 401, "Account.sessionVersion bump ends the session");
    const tA2 = await testSessionToken(adminA.id);
    assert.equal(await sessionOk(tA2), 200);

    // Row state: revoked, expired; logout revokes.
    const c2 = await claimsOf(tA2);
    await base.loginSession.update({ where: { id: c2.jti }, data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal(await sessionOk(tA2), 401, "expired row");
    const tA3 = await testSessionToken(adminA.id);
    assert.equal(await status(logout(withToken("/api/auth/logout", tA3, { method: "POST" }))), 200);
    assert.ok((await base.loginSession.findUniqueOrThrow({ where: { id: (await claimsOf(tA3)).jti } })).revokedAt, "logout revokes the row");
    assert.equal(await sessionOk(tA3), 401, "a copied cookie dies with logout");

    // Disabled account and removed membership.
    const tOfficeX = await testSessionToken(officeA.id);
    const officeAccount = (await claimsOf(tOfficeX)).accountId;
    await base.account.update({ where: { id: officeAccount }, data: { disabledAt: new Date() } });
    assert.equal(await sessionOk(tOfficeX), 401, "disabled account");
    await base.account.update({ where: { id: officeAccount }, data: { disabledAt: null } });
    assert.equal(await sessionOk(tOfficeX), 200);
    await base.user.update({ where: { id: officeA.id }, data: { status: "REMOVED" } });
    assert.equal(await sessionOk(tOfficeX), 401, "removed membership");
    await base.user.update({ where: { id: officeA.id }, data: { status: "ACTIVE" } });

    // Role change through the route bumps msv: Office's old token stops working.
    const tA4 = await testSessionToken(adminA.id);
    const tOffice = await testSessionToken(officeA.id);
    const put = (target: typeof officeA, body: Record<string, unknown>) =>
      updateEmployee(withToken(`/api/employees/${target.id}`, tA4, { method: "PUT", body: { fullName: target.fullName, email: target.email, ...body } }), { params: Promise.resolve({ employeeId: target.id }) });
    assert.equal(await status(put(officeA, { role: "FIELD" })), 200);
    let office = await fresh(officeA.id);
    assert.equal(office.sessionVersion, officeA.sessionVersion + 1, "role change bumps sessionVersion");
    assert.equal(await sessionOk(tOffice), 401, "old token after role change");
    const tOffice2 = await testSessionToken(office.id);
    assert.equal(await sessionOk(tOffice2), 200, "a token with the new version works");
    // No-op edit (same role, still active, no password): no bump.
    assert.equal(await status(put(office, { role: "FIELD" })), 200);
    assert.equal((await fresh(office.id)).sessionVersion, office.sessionVersion);
    // A password in the edit is refused (Sentinel should-fix 1: sign-in uses the Account password); nothing changes.
    assert.equal(await status(put(office, { role: "FIELD", password: "synthetic-pass-123" })), 400);
    assert.equal((await fresh(office.id)).sessionVersion, office.sessionVersion, "no bump, nothing written");
    assert.equal((await fresh(office.id)).passwordHash, office.passwordHash);
    assert.equal(await status(put(office, { role: "FIELD", password: "" })), 200, "an empty password field is ignored");
    // Deactivation bumps (and the user is inactive anyway); reactivation bumps again.
    const tOffice3 = await testSessionToken(office.id);
    assert.equal(await status(put(office, { role: "FIELD", isActive: false })), 200);
    office = await fresh(office.id);
    assert.equal(await sessionOk(tOffice3), 401);
    assert.equal(await status(put(office, { role: "FIELD", isActive: true })), 200);
    assert.equal(await sessionOk(await testSessionToken(office.id)), 200);

    // Company not ACTIVE: 403 on the API, then fine again.
    for (const s of ["SUSPENDED", "LOCKED_UNPAID", "DELETED"] as const) {
      await base.company.update({ where: { id: A }, data: { status: s } });
      const res = await listClients(withToken("/api/clients", tA4));
      assert.equal(res.status, 403, s);
      assert.deepEqual(await res.json(), { message: "This company account is not active." });
      assert.equal(await sessionOk(tA4), 401, `${s}: no session`);
      assert.equal(await status(listClients(withToken("/api/clients", tB))), 200, "B unaffected");
    }
    await base.company.update({ where: { id: A }, data: { status: "ACTIVE" } });
    assert.equal(await status(listClients(withToken("/api/clients", tA4))), 200);

    // Removing a membership that has signed in (DELETE is removal since Sentinel B2-12: the row stays as REMOVED)
    // revokes its session rows and the token stops working at once.
    const temp = await mk(A, "temp-a", "OFFICE");
    const tTemp = await testSessionToken(temp.id);
    assert.equal(await sessionOk(tTemp), 200);
    const del = await deleteEmployee(withToken(`/api/employees/${temp.id}`, tA4, { method: "DELETE" }), { params: Promise.resolve({ employeeId: temp.id }) });
    assert.equal(del.status, 200, await del.clone().text());
    assert.equal(await base.loginSession.count({ where: { membershipId: temp.id, revokedAt: null } }), 0, "sessions revoked");
    assert.ok(await base.loginSession.count({ where: { membershipId: temp.id } }) > 0, "rows kept (revoked)");
    assert.equal((await base.user.findUniqueOrThrow({ where: { id: temp.id } })).status, "REMOVED", "row kept");
    assert.equal(await sessionOk(tTemp), 401);

    console.log("session test passed: LoginSession row + account sv + membership msv + company re-checked per request; cross-company/account/membership, legacy, challenge-as-cookie, revoked, expired, disabled, removed and inactive-company sessions rejected; logout revokes; role/password/active changes bump msv");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
