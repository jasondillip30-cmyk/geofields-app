// Wave 2, dec4 spec §1 cost toggle on a real Postgres, SYNTHETIC data only. Proves: role defaults (ON Admin/Manager/Office, OFF others);
// Admin-only, reasoned, audited, versioned changes (409 on a stale value); hiding costs denies money APIs (finance:view) server-side, redacts
// the audit log and drilling report money, and the session tells screens; showing costs never grants a page a role cannot already open;
// an Admin who hides the Admin role keeps the setting and can turn it back on; company B is independent.
import assert from "node:assert/strict";
import { PrismaClient, type UserRole } from "@prisma/client";

import * as costRoute from "../src/app/api/admin/cost-visibility/route";
import * as revenue from "../src/app/api/revenue/summary/route";
import * as auditLogs from "../src/app/api/audit-logs/route";
import * as session from "../src/app/api/auth/session/route";
import * as reports from "../src/app/api/drilling-reports/route";
import { canAccess } from "../src/lib/auth/permissions";
import { canAccessWithCosts, DEFAULT_COST_VISIBILITY, redactCostFields } from "../src/lib/cost-visibility";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const B = "cmp_cost_b";
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function main() {
  // ---- pure ----
  assert.deepEqual(DEFAULT_COST_VISIBILITY, { ADMIN: true, MANAGER: true, OFFICE: true, STAFF: false, MECHANIC: false, FIELD: false });
  assert.equal(canAccessWithCosts("FIELD", "finance:view", true), false, "showing costs never grants finance:view");
  assert.equal(canAccessWithCosts("OFFICE", "finance:view", false), false);
  assert.equal(canAccessWithCosts("OFFICE", "finance:view", undefined), true, "not loaded yet: role default");
  assert.equal(canAccessWithCosts("OFFICE", "drilling:view", false), true, "non-cost permissions untouched");
  const when = new Date("2026-01-01T00:00:00Z");
  assert.deepEqual(redactCostFields({ a: { billableAmount: 5, at: when }, list: [{ unitRate: 1 }] }, false), { a: { billableAmount: "hidden", at: when }, list: [{ unitRate: "hidden" }] }, "dates kept, nested keys hidden");

  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    const fx = memberFixtures(base);
    await fx.company(B, "Cost B");
    const roles: UserRole[] = ["ADMIN", "MANAGER", "OFFICE", "STAFF", "MECHANIC", "FIELD"];
    const users = Object.fromEntries(await Promise.all(roles.map(async (r) => [r, await fx.member(COMPANY_A, `cost-${r.toLowerCase()}`, r)] as const))) as unknown as Record<UserRole, { id: string }>;
    const adminB = await fx.member(B, "cost-admin-b", "ADMIN");
    const managerB = await fx.member(B, "cost-manager-b", "MANAGER");
    const as = async (userId: string, path: string, handler: (r: never) => Promise<Response>, method = "GET", body?: unknown) => fx.json(handler(fx.req(path, await fx.token(userId), method, body) as never));
    const rev = (id: string) => as(id, "/api/revenue/summary", revenue.GET as never);
    const me = async (id: string) => (await as(id, "/api/auth/session", session.GET as never)).body!.user.costsVisible as boolean;
    const put = (id: string, body: unknown) => as(id, "/api/admin/cost-visibility", costRoute.PUT as never, "PUT", body);

    // ---- defaults ----
    for (const r of roles) {
      const res = await rev(users[r].id);
      assert.equal(res.status, canAccess(r, "finance:view") && DEFAULT_COST_VISIBILITY[r] ? 200 : 403, `${r} default on a money API`);
      assert.equal(await me(users[r].id), DEFAULT_COST_VISIBILITY[r], `${r} session costsVisible default`);
    }
    const list = await as(users.ADMIN.id, "/api/admin/cost-visibility", costRoute.GET as never);
    assert.deepEqual(list.body!.data.map((x: Json) => [x.role, x.visible, x.isDefault]), roles.map((r) => [r, DEFAULT_COST_VISIBILITY[r], true]));

    // ---- Admin only, reason required, known roles, stale value ----
    for (const r of ["MANAGER", "OFFICE", "FIELD"] as const) assert.equal((await put(users[r].id, { role: "MANAGER", value: false, expectedValue: true, reason: "not allowed" })).status, 403, `${r} cannot change it`);
    assert.equal((await as(users.MANAGER.id, "/api/admin/cost-visibility", costRoute.GET as never)).status, 403);
    assert.equal((await put(users.ADMIN.id, { role: "MANAGER", value: false, expectedValue: true, reason: "no" })).status, 400, "reason too short");
    assert.equal((await put(users.ADMIN.id, { role: "CLIENT", value: false, expectedValue: true, reason: "unknown role" })).status, 400);
    assert.equal((await put(users.ADMIN.id, { role: "MANAGER", value: false, expectedValue: false, reason: "stale view of the value" })).status, 409, "stale expected value");
    assert.equal(await base.costVisibilitySetting.count(), 0, "refused: nothing stored");

    // ---- hide Manager ----
    const auditsBefore = await base.auditLog.count({ where: { entityType: "cost_visibility" } });
    const hide = await put(users.ADMIN.id, { role: "MANAGER", value: false, expectedValue: true, reason: "Pilot: managers see progress only" });
    assert.deepEqual([hide.status, hide.body!.data.visible, hide.body!.data.version], [200, false, 1]);
    const audit = await base.auditLog.findFirstOrThrow({ where: { entityType: "cost_visibility", entityId: "MANAGER" }, orderBy: { createdAt: "desc" } });
    assert.deepEqual([audit.module, audit.action, audit.actorId, audit.companyId, JSON.parse(audit.beforeValueJson!), JSON.parse(audit.afterValueJson!).reason], ["admin_settings", "cost_visibility_changed", users.ADMIN.id, COMPANY_A, { role: "MANAGER", visible: true }, "Pilot: managers see progress only"]);
    assert.equal(await base.auditLog.count({ where: { entityType: "cost_visibility" } }), auditsBefore + 1);
    assert.equal((await rev(users.MANAGER.id)).status, 403, "Manager: money API denied");
    assert.match(JSON.stringify((await rev(users.MANAGER.id)).body), /costs are hidden/);
    assert.equal(await me(users.MANAGER.id), false);
    assert.equal((await rev(users.OFFICE.id)).status, 200, "Office unaffected");
    assert.equal((await rev(managerB.id)).status, 200, "company B's Manager unaffected");
    // audit log: Manager sees no cost figures (and not the Admin-only settings history); Admin does
    await base.auditLog.create({ data: { companyId: COMPANY_A, module: "drilling-replace", entityType: "drilling-summary", entityId: "cv-1", action: "replace", actorName: "T", beforeValueJson: JSON.stringify({ billable_amount: "4321.09" }) } });
    const mFeed = await as(users.MANAGER.id, "/api/audit-logs?entityType=drilling-summary", auditLogs.GET as never);
    assert.equal(mFeed.body!.data[0].beforeValue.billable_amount, "hidden");
    const oFeed = await as(users.OFFICE.id, "/api/audit-logs?entityType=drilling-summary", auditLogs.GET as never);
    assert.equal(oFeed.body!.data[0].beforeValue.billable_amount, "4321.09", "Office (ON) sees it");
    // re-saving the same value: no change, no audit entry
    const same = await put(users.ADMIN.id, { role: "MANAGER", value: false, expectedValue: false, reason: "same value again" });
    assert.deepEqual([same.status, same.body!.data.changed], [200, false]);
    assert.equal(await base.auditLog.count({ where: { entityType: "cost_visibility" } }), auditsBefore + 1);

    // ---- show Field: no grant ----
    assert.equal((await put(users.ADMIN.id, { role: "FIELD", value: true, expectedValue: false, reason: "Field leads see project money" })).status, 200);
    assert.equal((await rev(users.FIELD.id)).status, 403, "Field still has no finance:view");
    assert.equal(await me(users.FIELD.id), true);

    // ---- drilling report money follows the toggle ----
    const client = await base.client.create({ data: { companyId: COMPANY_A, name: "Cost Test Co" } });
    const project = await base.project.create({ data: { companyId: COMPANY_A, clientId: client.id, name: "Cost Pit", location: "L", startDate: new Date("2020-01-01"), contractRatePerM: 85 } });
    const rig = await base.rig.create({ data: { companyId: COMPANY_A, rigCode: "COST-RIG", model: "m", serialNumber: "cost-1" } });
    await base.drillReport.create({ data: { companyId: COMPANY_A, projectId: project.id, rigId: rig.id, clientId: client.id, date: new Date("2026-01-05"), holeNumber: "COST-H1", areaLocation: "North", fromMeter: 0, toMeter: 10, totalMetersDrilled: 10, workHours: 5, billableAmount: 777.77, approvalStatus: "APPROVED", submittedById: users.ADMIN.id } as never });
    const rAdmin = await as(users.ADMIN.id, "/api/drilling-reports", reports.GET as never);
    assert.equal(rAdmin.status, 200, JSON.stringify(rAdmin.body).slice(0, 300));
    assert.match(JSON.stringify(rAdmin.body), /"billableAmount":850.*"contractRatePerM":85.*"billableActivity":850/s, "Admin: effective billable (10 m x 85), contract rate, stats");
    const rManager = await as(users.MANAGER.id, "/api/drilling-reports", reports.GET as never);
    assert.equal(rManager.status, 200);
    assert.doesNotMatch(JSON.stringify(rManager.body), /850|"contractRatePerM":85|777\.77/, "Manager hidden: no billable amount, rate or stats money in drilling reports");
    assert.equal(rManager.body!.data[0].billableAmount, "hidden");
    assert.equal(rManager.body!.data[0].totalMetersDrilled, 10, "operational values stay");
    const rStaff = await as(users.STAFF.id, "/api/drilling-reports", reports.GET as never);
    assert.doesNotMatch(JSON.stringify(rStaff.body), /850|"contractRatePerM":85|777\.77/, "Staff (default OFF) too");

    // ---- hide Admin: no lock-out ----
    assert.equal((await put(users.ADMIN.id, { role: "ADMIN", value: false, expectedValue: true, reason: "Test: hide from Admins" })).status, 200);
    assert.equal((await rev(users.ADMIN.id)).status, 403, "Admin: money API denied");
    assert.equal(await me(users.ADMIN.id), false);
    assert.equal((await as(users.ADMIN.id, "/api/admin/cost-visibility", costRoute.GET as never)).status, 200, "the setting stays reachable");
    assert.equal((await rev(adminB.id)).status, 200, "company B's Admin unaffected");
    const back = await put(users.ADMIN.id, { role: "ADMIN", value: true, expectedValue: false, reason: "Test: Admins see costs again" });
    assert.deepEqual([back.status, back.body!.data.version], [200, 2]);
    assert.equal((await rev(users.ADMIN.id)).status, 200, "Admin can turn costs back on");
    // concurrency: two Admins flip the same switch from the same view: one wins, one 409
    const admin2 = await fx.member(COMPANY_A, "cost-admin-2", "ADMIN");
    const [c1, c2] = await Promise.all([
      put(users.ADMIN.id, { role: "OFFICE", value: false, expectedValue: true, reason: "race one of two" }),
      put(admin2.id, { role: "OFFICE", value: false, expectedValue: true, reason: "race two of two" })
    ]);
    assert.deepEqual([c1.status, c2.status].sort(), [200, 409], `${c1.status} ${c2.status}`);
    assert.equal(await base.auditLog.count({ where: { entityType: "cost_visibility", entityId: "OFFICE" } }), 1);
    assert.equal(await base.costVisibilitySetting.count({ where: { companyId: B } }), 0, "company B untouched");
    console.log("cost visibility passed: defaults per role; Admin-only, reasoned, audited, versioned, 409 on stale/race; hiding denies money APIs, redacts audit log and drilling report money, session tells screens; showing never grants; Admin can hide and restore Admin; company B independent");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
