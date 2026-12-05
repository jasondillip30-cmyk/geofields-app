// Redesign A slice 1, "Field money" acceptance (specs/redesign-A-slice1-brief.md): on a real local Postgres with SYNTHETIC data, a Field user (costs OFF)
// gets API JSON with NO money keys at all on every Field-reachable route (omitted, never "hidden", never 0); an Admin (costs ON) still sees money; turning the
// Admin's costs OFF hides it again (the existing "hidden" marker, in both Simple and Detailed since both read the same API). Metres, dates, hours, hole, rig and
// review flags stay for everyone. Field with the toggle ON still gets no money (no finance:view: the toggle never grants).
import assert from "node:assert/strict";
import { PrismaClient, type UserRole } from "@prisma/client";

import * as costRoute from "../src/app/api/admin/cost-visibility/route";
import * as reports from "../src/app/api/drilling-reports/route";
import * as shiftGrid from "../src/app/api/drilling-reports/shift-grid/route";
import * as consumables from "../src/app/api/drilling-reports/consumables/route";
import * as projectsApi from "../src/app/api/projects/route";
import * as rigsApi from "../src/app/api/rigs/route";
import * as breakdownsApi from "../src/app/api/breakdowns/route";
import * as spendingReports from "../src/app/api/spending/drilling-reports/route";
import * as spendingSummary from "../src/app/api/spending/drilling-reports/summary/route";
import * as offlineApi from "../src/app/api/offline-drilling/route";
import * as summariesApi from "../src/app/api/drilling-summaries/route";
import * as revenue from "../src/app/api/revenue/summary/route";
import * as expenseAnalytics from "../src/app/api/expenses/analytics/route";
import * as profit from "../src/app/api/profit/summary/route";
import { isCostKey, omitCostFields, redactCostFields } from "../src/lib/cost-visibility";
import { shapeMoneyForRole } from "../src/lib/cost-visibility-pages";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

/** Every key (at any depth) of a JSON value that is a cost key. `counts` objects hold record COUNTS (not money, the route leaves them alone), so they are skipped. */
function costKeysIn(value: unknown, path = "$"): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => costKeysIn(v, `${path}[${i}]`));
  if (!value || typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => (k === "counts" ? [] : [...(isCostKey(k) ? [`${path}.${k}`] : []), ...costKeysIn(v, `${path}.${k}`)]));
}

async function main() {
  // ---- pure: omit removes, never replaces; redact keeps its marker; shapeMoneyForRole picks by role ----
  const sample = { id: "x", billableAmount: 5, nested: { unitRate: 2, metres: 10, list: [{ revenue: 1, hole: "H" }] }, change: { field: "billable_amount", old: 1, new: 2 } };
  assert.deepEqual(omitCostFields(sample, false), { id: "x", nested: { metres: 10, list: [{ hole: "H" }] }, change: { field: "billable_amount" } });
  assert.equal(omitCostFields(sample, true), sample);
  assert.equal((redactCostFields(sample, false) as Json).billableAmount, "hidden", "redactCostFields is unchanged");
  assert.deepEqual(costKeysIn(omitCostFields(sample, false)), [], "no cost key survives omit");
  assert.deepEqual(shapeMoneyForRole(sample, "FIELD", true), omitCostFields(sample, false), "Field with the toggle ON: still omitted (no finance:view)");
  assert.deepEqual(shapeMoneyForRole(sample, "FIELD", false), omitCostFields(sample, false));
  assert.deepEqual(shapeMoneyForRole(sample, "STAFF", true), omitCostFields(sample, false));
  assert.equal((shapeMoneyForRole(sample, "MANAGER", false) as Json).billableAmount, "hidden", "a finance role with costs OFF keeps the hidden marker");
  assert.equal(shapeMoneyForRole(sample, "ADMIN", true), sample, "costs ON: untouched");
  assert.deepEqual(shapeMoneyForRole(sample, null, true), omitCostFields(sample, false), "unknown role fails closed");

  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    const fx = memberFixtures(base);
    const roles: UserRole[] = ["ADMIN", "FIELD"];
    const users = Object.fromEntries(await Promise.all(roles.map(async (r) => [r, await fx.member(COMPANY_A, `rdf-${r.toLowerCase()}`, r)] as const))) as unknown as Record<UserRole, { id: string }>;
    const as = async (userId: string, path: string, handler: (r: never, c?: never) => Promise<Response>, method = "GET", body?: unknown) => fx.json(handler(fx.req(path, await fx.token(userId), method, body) as never, { params: Promise.resolve({}) } as never));
    const ADMIN = users.ADMIN.id, FIELD = users.FIELD.id;

    const client = await base.client.create({ data: { companyId: COMPANY_A, name: "Field Money Co" } });
    const rig = await base.rig.create({ data: { companyId: COMPANY_A, rigCode: "RDF-RIG", model: "m", serialNumber: "rdf-1", status: "ACTIVE" } as never });
    const project = await base.project.create({ data: { companyId: COMPANY_A, clientId: client.id, name: "Field Money Pit", location: "L", startDate: new Date("2020-01-01"), status: "ACTIVE", assignedRigId: rig.id, contractRatePerM: 7351 } as never });
    await base.projectBillingRateItem.create({ data: { companyId: COMPANY_A, projectId: project.id, itemCode: "METER_DRILLED", label: "Metres", unit: "m", unitRate: 8731 } });
    await base.drillReport.create({ data: { companyId: COMPANY_A, projectId: project.id, rigId: rig.id, clientId: client.id, date: new Date("2026-02-05"), holeNumber: "RDF-H1", areaLocation: "North", fromMeter: 0, toMeter: 10, totalMetersDrilled: 10, workHours: 5, billableAmount: 5521.37, approvalStatus: "APPROVED", submittedById: ADMIN } as never });
    const MONEY = /7351|8731|5521\.37|55\.2137/;

    // ---- Field (costs OFF by default): every Field-reachable GET carries no cost key and none of the synthetic figures ----
    const fieldRoutes: Array<[string, string, (r: never, c?: never) => Promise<Response>]> = [
      ["projects list", "/api/projects", projectsApi.GET as never],
      ["projects scoped", `/api/projects?projectId=${project.id}`, projectsApi.GET as never],
      ["projects filtered", `/api/projects?clientId=${client.id}`, projectsApi.GET as never],
      ["drilling reports", "/api/drilling-reports", reports.GET as never],
      ["drilling reports (project)", `/api/drilling-reports?projectId=${project.id}`, reports.GET as never],
      ["rigs", "/api/rigs", rigsApi.GET as never],
      ["breakdowns", "/api/breakdowns", breakdownsApi.GET as never],
      ["shift grid", `/api/drilling-reports/shift-grid?projectId=${project.id}`, shiftGrid.GET as never],
      ["consumables", `/api/drilling-reports/consumables?projectId=${project.id}`, consumables.GET as never],
      ["spending drilling reports", "/api/spending/drilling-reports", spendingReports.GET as never],
      ["spending drilling summary", "/api/spending/drilling-reports/summary", spendingSummary.GET as never],
      ["offline drilling", "/api/offline-drilling", offlineApi.GET as never],
      ["drilling summaries", "/api/drilling-summaries", summariesApi.GET as never]
    ];
    const probed: string[] = [];
    const recordCounts = new Set(["drilling summaries:$.total"]); // a page-size record count named "total", not money
    for (const [name, path, handler] of fieldRoutes) {
      const res = await as(FIELD, path, handler);
      probed.push(`${name}=${res.status}`);
      if (res.status === 403 || res.status === 404) continue; // a refusal is fine for a money-only route
      assert.ok(res.status < 400, `${name}: ${res.status} ${JSON.stringify(res.body).slice(0, 160)}`);
      assert.deepEqual(costKeysIn(res.body).filter((k) => !recordCounts.has(`${name}:${k}`)), [], `${name}: Field JSON has no cost key`);
      assert.doesNotMatch(JSON.stringify(res.body), MONEY, `${name}: no synthetic money figure`);
      assert.doesNotMatch(JSON.stringify(res.body), /"hidden"/, `${name}: omitted, not a hidden marker`);
    }
    // operational values stay for Field: metres, hole, rig, dates, status
    const fRep = await as(FIELD, "/api/drilling-reports", reports.GET as never);
    assert.equal(fRep.status, 200);
    const frow = fRep.body!.data.find((x: Json) => x.holeNumber === "RDF-H1");
    assert.deepEqual([frow.totalMetersDrilled, frow.holeNumber, frow.approvalStatus, frow.workHours], [10, "RDF-H1", "APPROVED", 5], "metres, hole, status and hours stay");
    assert.ok(frow.rigId && frow.date, "rig and date stay");
    assert.ok(!("billableAmount" in frow) && !("stats" in {}), "no billableAmount key");
    const fProj = await as(FIELD, "/api/projects", projectsApi.GET as never);
    const pRow = fProj.body!.data.find((x: Json) => x.id === project.id);
    assert.deepEqual([pRow.name, pRow.client.name, pRow.assignedRig.rigCode], ["Field Money Pit", "Field Money Co", "RDF-RIG"], "name, client, rig stay");
    assert.ok(!("contractRatePerM" in pRow) && !("contractDayRate" in pRow) && !("contractLumpSumValue" in pRow), "no contract money key");
    assert.ok(pRow.billingRateItems.every((i: Json) => !("unitRate" in i)), "no rate-line rate key");

    // ---- Field money endpoints refuse (403), never zero ----
    for (const [name, path, handler] of [["revenue", "/api/revenue/summary", revenue.GET], ["expense analytics", "/api/expenses/analytics?basis=project-expenses", expenseAnalytics.GET], ["profit", "/api/profit/summary", profit.GET]] as const) {
      const res = await as(FIELD, path, handler as never);
      assert.equal(res.status, 403, `${name}: Field is refused`);
    }

    // ---- Admin, costs ON: money is there ----
    const aProj = await as(ADMIN, "/api/projects", projectsApi.GET as never);
    const aRow = aProj.body!.data.find((x: Json) => x.id === project.id);
    assert.equal(aRow.contractRatePerM, 7351, "Admin sees the contract rate");
    assert.equal(aRow.billingRateItems[0].unitRate, 8731);
    const aRep = await as(ADMIN, "/api/drilling-reports", reports.GET as never);
    assert.equal(aRep.body!.data.find((x: Json) => x.holeNumber === "RDF-H1").billableAmount, 5521.37, "Admin sees the stored billable amount");
    assert.equal((await as(ADMIN, "/api/revenue/summary", revenue.GET as never)).status, 200);

    // ---- Field with the toggle ON: still no money (no finance:view) ----
    const showField = await as(ADMIN, "/api/admin/cost-visibility", costRoute.PUT as never, "PUT", { role: "FIELD", value: true, expectedValue: false, reason: "Field money acceptance test" });
    assert.equal(showField.status, 200);
    const fOn = await as(FIELD, "/api/projects", projectsApi.GET as never);
    assert.doesNotMatch(JSON.stringify(fOn.body), MONEY, "Field + toggle ON: projects still carry no money");
    assert.deepEqual(costKeysIn(fOn.body), [], "Field + toggle ON: no cost key");
    const fOnRep = await as(FIELD, "/api/drilling-reports", reports.GET as never);
    assert.deepEqual(costKeysIn(fOnRep.body), [], "Field + toggle ON: reports carry no cost key");
    assert.equal((await as(FIELD, "/api/revenue/summary", revenue.GET as never)).status, 403);

    // ---- Admin, costs turned OFF: the marker, no figures (Simple and Detailed read this same payload) ----
    const hideAdmin = await as(ADMIN, "/api/admin/cost-visibility", costRoute.PUT as never, "PUT", { role: "ADMIN", value: false, expectedValue: true, reason: "Field money acceptance test" });
    assert.equal(hideAdmin.status, 200);
    const aOff = await as(ADMIN, "/api/projects", projectsApi.GET as never);
    assert.doesNotMatch(JSON.stringify(aOff.body), MONEY, "Admin costs OFF: no figure in the JSON");
    assert.equal(aOff.body!.data.find((x: Json) => x.id === project.id).contractRatePerM, "hidden");
    const aOffRep = await as(ADMIN, "/api/drilling-reports", reports.GET as never);
    assert.doesNotMatch(JSON.stringify(aOffRep.body), MONEY);
    assert.equal(aOffRep.body!.data.find((x: Json) => x.holeNumber === "RDF-H1").totalMetersDrilled, 10, "metres stay with costs OFF");

    console.log(`redesign field money: ok (${probed.join(", ")})`);
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
