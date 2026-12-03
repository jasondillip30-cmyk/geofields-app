// Sentinel phase-2 F5: session lifetime is 8 h (spec 3.2), and a data page checks the role's permission with the
// role the DATABASE has now (not the token's), so a role changed by seed/SQL without a sessionVersion bump is
// honoured at once. Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { decodeJwt } from "jose";

import { pageAccessDecision } from "../src/lib/auth/page-session";
import { resolveActiveSession } from "../src/lib/auth/active-session";
import { signSessionToken, verifySessionToken } from "../src/lib/auth/session";
import { SESSION_TTL_SECONDS } from "../src/lib/auth/session-config";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { sessionClaimsFor } from "./lib/mc-session";

async function main() {
  assert.equal(SESSION_TTL_SECONDS, 8 * 60 * 60, "session lifetime is 8 hours");
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    assert.equal(await base.user.count(), 0, "start with an empty disposable database");
    const user = await base.user.create({ data: { companyId: "cmp_geofields", email: "ttl.user@example.invalid", fullName: "Ttl", passwordHash: "synthetic-not-a-login", role: "ADMIN" } });
    const token = await signSessionToken(sessionClaimsFor(user));
    const claims = decodeJwt(token);
    assert.equal((claims.exp ?? 0) - (claims.iat ?? 0), 8 * 60 * 60, "token expires 8 h after issue");

    const first = await resolveActiveSession(await verifySessionToken(token));
    assert.equal(first.status, "active");
    if (first.status !== "active") return;
    assert.equal(pageAccessDecision(first.session, "clients:view"), "ok");

    // Role changed outside the employees API (no sessionVersion bump): the same token now carries the new role.
    await base.user.update({ where: { id: user.id }, data: { role: "STAFF" } });
    const after = await resolveActiveSession(await verifySessionToken(token));
    assert.equal(after.status, "active", "still a valid session (no bump)");
    if (after.status !== "active") return;
    assert.equal(after.session.role, "STAFF", "role comes from the database");
    assert.equal(pageAccessDecision(after.session, "clients:view"), "unauthorized", "STAFF has no clients:view");
    assert.equal(pageAccessDecision(after.session, "projects:view"), "ok", "STAFF keeps projects:view");

    console.log("session ttl + page access passed: 8 h token, page permission uses the database role");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
