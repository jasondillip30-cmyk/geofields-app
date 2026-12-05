// F-P1 / F-P3 follow-up on a real Postgres, SYNTHETIC data only: the dashboard, profit, revenue and summary-report routes read each drill report's STORED billableAmount (as the
// list and the spending summary do) and price only a legacy never-priced row (stored 0 + billable lines + not before the project start) with the rate in force on its date.
// Cost-toggle redaction is unchanged: with costs OFF none of these routes returns the amounts (stored or recomputed).
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";

import * as costRoute from "../src/app/api/admin/cost-visibility/route";
import * as dashboard from "../src/app/api/dashboard/summary/route";
import * as profit from "../src/app/api/profit/summary/route";
import * as reports from "../src/app/api/drilling-reports/route";
import * as revenue from "../src/app/api/revenue/summary/route";
import * as summaryReport from "../src/app/api/summary-report/route";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const M = (n: number) => ({ itemCode: "METER_DRILLED", unit: "meter", quantity: n });

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    const fx = memberFixtures(base);
    const admin = await fx.member(COMPANY_A, "sa-admin", "ADMIN");
    const manager = await fx.member(COMPANY_A, "sa-manager", "MANAGER");
    const call = async (who: string, path: string, h: (r: never, c: never) => Promise<Response>, ctx: unknown = {}, method = "GET", body?: unknown) =>
      fx.json(h(fx.req(path, await fx.token(who), method, body) as never, ctx as never));

    const client = await base.client.create({ data: { companyId: COMPANY_A, name: "SA Co" } });
    const rig = await base.rig.create({ data: { companyId: COMPANY_A, rigCode: "SA-RIG", model: "m", serialNumber: "sa-1", status: "ACTIVE" } as never });
    const project = await base.project.create({ data: { companyId: COMPANY_A, clientId: client.id, name: "SA Pit", location: "L", startDate: new Date("2020-01-01"), status: "ACTIVE", assignedRigId: rig.id, contractRatePerM: 7.77 } as never });
    await base.projectBillingRateItem.create({ data: { companyId: COMPANY_A, projectId: project.id, itemCode: "METER_DRILLED", label: "Drilled meters", unit: "meter", unitRate: 55.55 } as never });
    let hole = 0;
    const create = async (date: string, lines: unknown[]) => {
      const res = await call(admin.id, "/api/drilling-reports", reports.POST as never, {}, "POST", { date, projectId: project.id, rigId: rig.id, holeNumber: `SA-H${++hole}`, areaLocation: "North", fromMeter: 0, toMeter: 10, totalMetersDrilled: 10, workHours: 5, shift: "DAY", billableLines: lines });
      assert.equal(res.status, 201, JSON.stringify(res.body).slice(0, 300));
      return res.body!.data.id as string;
    };
    const edited = await create("2026-03-10", [M(10)]); // priced 555.50 at creation
    const legacy = await create("2026-03-11", [M(14)]); // 14 m x 55.55 = 777.70
    const before = await create("2019-12-31", [M(10)]);  // before the project start: unpriced
    const noLines = await create("2026-03-12", []);      // contract fallback 10 m x 7.77 = 77.70 stored at save time
    await base.drillReport.update({ where: { id: edited }, data: { billableAmount: 4321.09 } }); // an edit after pricing: stored differs from lines x rate
    await base.drillReport.update({ where: { id: legacy }, data: { billableAmount: 0 } });       // legacy never-priced row (column is NOT NULL DEFAULT 0)
    await base.drillReport.update({ where: { id: before }, data: { billableAmount: 0 } });
    await base.drillReport.update({ where: { id: noLines }, data: { billableAmount: 0 } });      // stored 0, no lines: stays 0
    await base.drillReport.updateMany({ data: { approvalStatus: "APPROVED", approvedAt: new Date(), approvedById: admin.id } });
    const WANT = 5098.79; // 4321.09 stored + 777.70 legacy priced live; the other two stay 0
    const has = (body: unknown, n: string) => new RegExp(`(?<![\\d.])${n.replace(".", "\\.")}(?![\\d])`).test(JSON.stringify(body));

    // ---- Admin (costs ON): totals are the stored amounts + the legacy row priced live ----
    const rev = await call(admin.id, "/api/revenue/summary", revenue.GET as never);
    assert.equal(rev.status, 200, JSON.stringify(rev.body).slice(0, 300));
    assert.ok(has(rev.body, "5098.79"), `revenue summary total ${WANT} (old code read raw stored amounts: 4321.09): ${JSON.stringify(rev.body).slice(0, 400)}`);
    const pr = await call(admin.id, "/api/profit/summary", profit.GET as never);
    assert.equal(pr.status, 200, JSON.stringify(pr.body).slice(0, 300));
    assert.ok(has(pr.body, "5098.79"), `profit summary revenue ${WANT}: ${JSON.stringify(pr.body).slice(0, 400)}`);
    const sr = await call(admin.id, "/api/summary-report", summaryReport.GET as never);
    assert.equal(sr.status, 200, JSON.stringify(sr.body).slice(0, 300));
    assert.ok(has(sr.body, "5098.79"), `summary report revenue ${WANT}: ${JSON.stringify(sr.body).slice(0, 400)}`);
    const dash = await call(admin.id, "/api/dashboard/summary", dashboard.GET as never);
    assert.equal(dash.status, 200, JSON.stringify(dash.body).slice(0, 300));
    assert.ok(has(dash.body, "5098.79"), `dashboard revenue ${WANT}: ${JSON.stringify(dash.body).slice(0, 400)}`);
    assert.ok(!has(rev.body, "4321.09") || has(rev.body, "5098.79"), "the stored amount alone is not the total");
    // a non-zero stored amount is never recomputed: 4321.09 stays (lines x rate would be 555.50)
    assert.ok(!has(rev.body, "555.5"), "the edited report keeps its stored amount, not lines x rate");

    // ---- cost toggle OFF for Managers: redaction is unchanged (no stored or recomputed amount in any of these responses) ----
    const hide = await call(admin.id, "/api/admin/cost-visibility", costRoute.PUT as never, {}, "PUT", { role: "MANAGER", value: false, expectedValue: true, reason: "Stored amounts redaction check" });
    assert.equal(hide.status, 200, JSON.stringify(hide.body).slice(0, 300));
    for (const [name, path, h] of [["dashboard", "/api/dashboard/summary", dashboard.GET], ["profit", "/api/profit/summary", profit.GET], ["revenue", "/api/revenue/summary", revenue.GET], ["summary-report", "/api/summary-report", summaryReport.GET]] as const) {
      const res = await call(manager.id, path, h as never);
      const text = JSON.stringify(res.body);
      assert.ok(res.status === 200 || res.status === 403, `${name} status ${res.status}`);
      for (const secret of ["5098.79", "4321.09", "777.7", "555.5"]) assert.ok(!has(res.body, secret), `${name}: no amount ${secret} with costs OFF: ${text.slice(0, 300)}`);
    }
    const adminStill = await call(admin.id, "/api/revenue/summary", revenue.GET as never);
    assert.ok(has(adminStill.body, "5098.79"), "the Admin still sees the totals (the toggle is per role)");

    console.log("stored amounts db passed: dashboard, profit, revenue and summary report use the stored amounts (an edited report keeps its stored amount; a legacy never-priced row is priced live; no lines / before start stay 0); costs OFF still redacts");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
