// Multi-company phase 2 (spec 3.1/3.2): the session carries companyId and sv (User.sessionVersion); every
// request re-checks both against the DB. Checks:
// - a valid token works; a token naming another company (forged or B's user with A's id) is 401;
// - a token without companyId/sv (pre-phase-2 format) is 401;
// - role change, deactivation and password change through the employees route bump sessionVersion: the old
//   token is 401, a token with the new version works;
// - a non-ACTIVE company: 403 "This company account is not active.", back to normal when ACTIVE again.
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { SignJWT } from "jose";
import { NextRequest } from "next/server";

import { GET as listClients } from "../src/app/api/clients/route";
import { GET as getSession } from "../src/app/api/auth/session/route";
import { PUT as updateEmployee } from "../src/app/api/employees/[employeeId]/route";
import { resolveAuthSecretBytes } from "../src/lib/auth/secret";
import { signSessionToken } from "../src/lib/auth/session";
import type { AuthSession } from "../src/lib/auth/session-types";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { sessionClaimsFor } from "./lib/mc-session";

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
    const tokenOf = (claims: AuthSession) => signSessionToken(claims);
    const status = async (res: Response | Promise<Response>) => (await res).status;
    const fresh = async (id: string) => base.user.findUniqueOrThrow({ where: { id } });

    // Valid tokens.
    const tA = await tokenOf(sessionClaimsFor(adminA));
    assert.equal(await status(getSession(withToken("/api/auth/session", tA))), 200);
    assert.equal(await status(listClients(withToken("/api/clients", await tokenOf(sessionClaimsFor(adminB))))), 200);

    // Cross-company: A's user presented as company B, and B's user presented as company A.
    assert.equal(await status(getSession(withToken("/api/auth/session", await tokenOf({ ...sessionClaimsFor(adminA), companyId: B })))), 401);
    assert.equal(await status(listClients(withToken("/api/clients", await tokenOf({ ...sessionClaimsFor(adminB), companyId: A })))), 401);
    assert.equal(await status(listClients(withToken("/api/clients", await tokenOf({ ...sessionClaimsFor(adminA), companyId: "cmp_nope" })))), 401);

    // Pre-phase-2 token format (no companyId / sv): not a session.
    const legacy = await new SignJWT({ userId: adminA.id, email: adminA.email, name: adminA.fullName, role: adminA.role })
      .setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("1h").sign(resolveAuthSecretBytes());
    assert.equal(await status(getSession(withToken("/api/auth/session", legacy))), 401);

    // sessionVersion: a stale or future value is refused.
    assert.equal(await status(getSession(withToken("/api/auth/session", await tokenOf({ ...sessionClaimsFor(adminA), sv: adminA.sessionVersion + 1 })))), 401);

    // Role change through the route bumps sv: Office's old token stops working.
    const tOffice = await tokenOf(sessionClaimsFor(officeA));
    const put = (target: typeof officeA, body: Record<string, unknown>) =>
      updateEmployee(withToken(`/api/employees/${target.id}`, tA, { method: "PUT", body: { fullName: target.fullName, email: target.email, ...body } }), { params: Promise.resolve({ employeeId: target.id }) });
    assert.equal(await status(put(officeA, { role: "FIELD" })), 200);
    let office = await fresh(officeA.id);
    assert.equal(office.sessionVersion, officeA.sessionVersion + 1, "role change bumps sessionVersion");
    assert.equal(await status(getSession(withToken("/api/auth/session", tOffice))), 401, "old token after role change");
    const tOffice2 = await tokenOf(sessionClaimsFor(office));
    assert.equal(await status(getSession(withToken("/api/auth/session", tOffice2))), 200, "a token with the new version works");
    // No-op edit (same role, still active, no password): no bump.
    assert.equal(await status(put(office, { role: "FIELD" })), 200);
    assert.equal((await fresh(office.id)).sessionVersion, office.sessionVersion);
    // Password change bumps.
    assert.equal(await status(put(office, { role: "FIELD", password: "synthetic-pass-123" })), 200);
    office = await fresh(office.id);
    assert.equal(await status(getSession(withToken("/api/auth/session", tOffice2))), 401, "old token after password change");
    // Deactivation bumps (and the user is inactive anyway); reactivation bumps again.
    const tOffice3 = await tokenOf(sessionClaimsFor(office));
    assert.equal(await status(put(office, { role: "FIELD", isActive: false })), 200);
    office = await fresh(office.id);
    assert.equal(await status(getSession(withToken("/api/auth/session", tOffice3))), 401);
    assert.equal(await status(put(office, { role: "FIELD", isActive: true })), 200);
    assert.equal(await status(getSession(withToken("/api/auth/session", await tokenOf(sessionClaimsFor(await fresh(office.id)))))), 200);

    // Company not ACTIVE: 403 on the API, then fine again.
    for (const s of ["SUSPENDED", "LOCKED_UNPAID", "DELETED"] as const) {
      await base.company.update({ where: { id: A }, data: { status: s } });
      const res = await listClients(withToken("/api/clients", tA));
      assert.equal(res.status, 403, s);
      assert.deepEqual(await res.json(), { message: "This company account is not active." });
      assert.equal(await status(getSession(withToken("/api/auth/session", tA))), 401, `${s}: no session`);
      assert.equal(await status(listClients(withToken("/api/clients", await tokenOf(sessionClaimsFor(adminB))))), 200, "B unaffected");
    }
    await base.company.update({ where: { id: A }, data: { status: "ACTIVE" } });
    assert.equal(await status(listClients(withToken("/api/clients", tA))), 200);

    console.log("session test passed: companyId + sessionVersion re-checked per request; cross-company, legacy, stale-version and inactive-company sessions rejected; role/password/active changes bump the version");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
