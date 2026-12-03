// GF-5 / Sentinel H2: a session token is only trusted while its user is active, with the DB role.
import assert from "node:assert/strict";
import { openGf5TestDb } from "./lib/gf5-route-test-harness";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

async function main() {
  const h = await openGf5TestDb();
  const { prisma, user, request, call } = h;
  const session = await import("../src/app/api/auth/session/route");
  const requisitions = await import("../src/app/api/requisitions/route");
  const profit = await import("../src/app/api/profit/summary/route");
  const auditLogs = await import("../src/app/api/audit-logs/route");
  try {
    const manager = await user("MANAGER", "h2-manager");
    // Live manager: allowed.
    assert.equal((await call(session.GET(await request("/api/auth/session", manager)), 200, "session")).user.role, "MANAGER");
    await call(requisitions.GET(await request("/api/requisitions", manager)), 200, "manager requisitions");
    await call(profit.GET(await request("/api/profit/summary", manager)), 200, "manager profit");

    // Deactivated while the token is still valid: every guarded API refuses it.
    await prisma.user.update({ where: { id: manager.id }, data: { isActive: false } });
    await call(session.GET(await request("/api/auth/session", manager)), 401, "inactive session");
    await call(requisitions.GET(await request("/api/requisitions", manager)), 403, "inactive requisitions");
    await call(profit.GET(await request("/api/profit/summary", manager)), 403, "inactive profit");
    await call(auditLogs.GET(await request("/api/audit-logs", manager)), 403, "inactive audit log");

    // Demoted while the token still says MANAGER: the DB role applies on the next request.
    await prisma.user.update({ where: { id: manager.id }, data: { isActive: true, role: "FIELD" } });
    assert.equal((await call(session.GET(await request("/api/auth/session", manager)), 200, "demoted session")).user.role, "FIELD");
    await call(requisitions.GET(await request("/api/requisitions", manager)), 403, "demoted requisitions");
    await call(profit.GET(await request("/api/profit/summary", manager)), 403, "demoted profit");

    // Promoted: also applies immediately (the token role is never trusted).
    const office = await user("OFFICE", "h2-office");
    await call(profit.GET(await request("/api/profit/summary", office)), 200, "office profit");
    await prisma.user.update({ where: { id: office.id }, data: { role: "FIELD" } });
    await call(profit.GET(await request("/api/profit/summary", office)), 403, "office demoted to field");

    // A token for a user id that no longer exists (or never did) is unauthenticated.
    const ghost = { id: "gf5-missing-user", fullName: "Ghost", email: "ghost@example.invalid", role: "ADMIN" as const, companyId: "cmp_geofields", sessionVersion: 1 };
    await call(session.GET(await request("/api/auth/session", ghost)), 401, "ghost session");
    await call(requisitions.GET(await request("/api/requisitions", ghost)), 401, "ghost requisitions");
    await call(requisitions.GET(await request("/api/requisitions", null)), 401, "anonymous");
    console.log("GF-5 H2 passed: deactivation, demotion and promotion apply on the next request; unknown users get 401.");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
