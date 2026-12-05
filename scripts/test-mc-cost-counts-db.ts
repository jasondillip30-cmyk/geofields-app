// Cost toggle (Frankie, Dec 5): with costs OFF the redaction replaces every cost-named key (COST_KEYS: total, amount, price, revenue, ...) with "hidden". A COUNT that is named like money
// (the expenses list's meta.counts.total) was hidden with it, which broke paging. This test sweeps every response a Manager can still reach with costs OFF and proves
//  (1) no count-like field is hidden, (2) the known counts stay visible numbers, (3) money stays redacted, and (4) the redaction itself is unchanged (a bare `total` is still hidden, `totalCount` is not).
// SYNTHETIC data only.
import assert from "node:assert/strict";
import fs from "node:fs";
import { PrismaClient } from "@prisma/client";

import * as costRoute from "../src/app/api/admin/cost-visibility/route";
import * as reports from "../src/app/api/drilling-reports/route";
import * as expensesApi from "../src/app/api/expenses/route";
import * as invExpenses from "../src/app/api/inventory/expenses/route";
import * as projectsApi from "../src/app/api/projects/route";
import * as summaryReport from "../src/app/api/summary-report/route";
import { isCostKey, redactCostFields } from "../src/lib/cost-visibility";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const hiddenPaths = (v: unknown, path = "$", out: string[] = []): string[] => {
  if (v === "hidden") out.push(path);
  else if (Array.isArray(v)) v.forEach((x) => hiddenPaths(x, `${path}[]`, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) hiddenPaths(x, `${path}.${k}`, out);
  return [...new Set(out)];
};
/** A path that names a count: the last key is `total` or ends in Count(s), or it sits inside counts / statusCounts / paging. */
const looksLikeCount = (path: string) => /(^|\.)(counts?|statusCounts|paging)(\.|$)/i.test(path) || /(Count|Counts)$/.test(path.split(".").pop()!) || path.split(".").pop() === "total";

async function main() {
  assertMcTestDatabaseUrl();
  // (4) the redaction is unchanged: the rename is the fix, not a new rule
  assert.deepEqual(redactCostFields({ counts: { total: 5, totalCount: 5 }, amount: 9, price: 3 }, false), { counts: { total: "hidden", totalCount: 5 }, amount: "hidden", price: "hidden" }, "a bare total / amount / price is still hidden; totalCount is not a cost key");
  assert.ok(isCostKey("total") && isCostKey("amount") && isCostKey("price") && !isCostKey("totalCount") && !isCostKey("recordCount"));
  const routeSource = fs.readFileSync("src/app/api/expenses/route.ts", "utf8");
  assert.match(routeSource, /counts: \{ totalCount: aggregateRows\.length/, "expenses list: counts.totalCount");
  assert.doesNotMatch(routeSource, /counts: \{ total:/, "expenses list: no bare counts.total");
  // other lists' counts are outside the redaction (drilling reports: only data and stats are redacted; spending routes are denied outright while costs are hidden)
  assert.match(fs.readFileSync("src/app/api/drilling-reports/route.ts", "utf8"), /counts and paging are operational[\s\S]{0,200}only data and stats are redacted/);

  const base = new PrismaClient();
  try {
    const fx = memberFixtures(base);
    const admin = await fx.member(COMPANY_A, "cc-admin", "ADMIN");
    const manager = await fx.member(COMPANY_A, "cc-manager", "MANAGER");
    const call = async (who: string, path: string, h: (r: never) => Promise<Response>, method = "GET", body?: unknown) => fx.json(h(fx.req(path, await fx.token(who), method, body) as never));

    const client = await base.client.create({ data: { companyId: COMPANY_A, name: "CC Co" } });
    const rig = await base.rig.create({ data: { companyId: COMPANY_A, rigCode: "CC-RIG", model: "m", serialNumber: "cc-1", status: "ACTIVE" } as never });
    const project = await base.project.create({ data: { companyId: COMPANY_A, clientId: client.id, name: "CC Pit", location: "L", startDate: new Date("2020-01-01"), status: "ACTIVE", assignedRigId: rig.id, contractRatePerM: 55.5 } as never });
    await base.projectBillingRateItem.create({ data: { companyId: COMPANY_A, projectId: project.id, itemCode: "METER_DRILLED", label: "Drilled meters", unit: "meter", unitRate: 8731 } as never });
    for (let i = 1; i <= 3; i += 1) {
      const res = await call(admin.id, "/api/drilling-reports", reports.POST as never, "POST", { date: `2026-03-0${i}`, projectId: project.id, rigId: rig.id, holeNumber: `CC-H${i}`, areaLocation: "North", fromMeter: 0, toMeter: 10, totalMetersDrilled: 10, workHours: 5, shift: "DAY", billableLines: [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 10 }] });
      assert.equal(res.status, 201, JSON.stringify(res.body).slice(0, 200));
    }
    for (const [amount, status] of [[1201.5, "SUBMITTED"], [1302.5, "REJECTED"], [1403.5, "DRAFT"]] as const) {
      await base.expense.create({ data: { companyId: COMPANY_A, date: new Date("2026-02-01"), amount, category: "Fuel", entrySource: "MANUAL", enteredByUserId: manager.id, approvalStatus: status } as never });
    }

    // costs ON (control): every count is a number
    const onExp = await call(manager.id, "/api/expenses", expensesApi.GET as never);
    assert.equal(onExp.status, 200, JSON.stringify(onExp.body).slice(0, 200));
    assert.equal(onExp.body!.meta.counts.totalCount, 3, "control: costs ON, 3 expenses");

    // hide costs for Managers
    const hide = await call(admin.id, "/api/admin/cost-visibility", costRoute.PUT as never, "PUT", { role: "MANAGER", value: false, expectedValue: true, reason: "Counts sweep" });
    assert.equal(hide.status, 200, JSON.stringify(hide.body).slice(0, 200));

    const swept: Array<[string, { status: number; body: Json | null }]> = [
      ["expenses", await call(manager.id, "/api/expenses", expensesApi.GET as never)],
      ["drilling reports", await call(manager.id, "/api/drilling-reports", reports.GET as never)],
      ["projects", await call(manager.id, "/api/projects", projectsApi.GET as never)],
      ["inventory expenses", await call(manager.id, "/api/inventory/expenses", invExpenses.GET as never)],
      ["summary report", await call(manager.id, "/api/summary-report", summaryReport.GET as never)]
    ];
    const [exp, drill, proj] = [swept[0][1], swept[1][1], swept[2][1]];
    for (const [name, res] of [["expenses", exp], ["drilling reports", drill], ["projects", proj]] as const) assert.equal(res.status, 200, `${name}: reachable with costs OFF (${JSON.stringify(res.body).slice(0, 160)})`);

    // (1) no count-like field is hidden, in ANY swept response
    for (const [name, res] of swept) {
      if (res.status !== 200) continue;
      const counted = hiddenPaths(res.body).filter(looksLikeCount);
      assert.deepEqual(counted, [], `${name}: no count is hidden by the redaction (old code hid meta.counts.total)`);
    }
    // (2) the known counts stay visible numbers
    assert.equal(exp.body!.meta.counts.totalCount, 3, "expenses: counts.totalCount stays the filtered record count");
    assert.equal(exp.body!.meta.counts.total, undefined, "expenses: no bare counts.total");
    for (const key of ["SUBMITTED", "REJECTED", "DRAFT"]) assert.equal(typeof (exp.body!.meta.counts[key] ?? exp.body!.meta.statusCounts[key]), "number", `expenses: ${key} count is a number`);
    assert.equal(typeof exp.body!.meta.expenseRecordCount, "number");
    assert.equal(typeof exp.body!.meta.recognizedExpenseRecordCount, "number");
    assert.equal(drill.body!.counts.total, 3, "drilling reports: counts.total is a number (outside the redaction)");
    assert.equal(drill.body!.stats.reportsLogged, 3, "drilling reports: stats.reportsLogged is a number");
    // (3) money stays redacted
    assert.equal(exp.body!.meta.totalExpenses, "hidden");
    assert.equal(exp.body!.meta.approvedIntentAmount, "hidden");
    assert.ok(drill.body!.data.every((r: Json) => r.billableAmount === "hidden"), "drilling reports: billableAmount hidden");
    assert.equal(drill.body!.stats.billableActivity, "hidden");
    assert.ok(proj.body!.data.every((p: Json) => p.contractRatePerM === "hidden"), "projects: contract rate hidden");
    assert.doesNotMatch(JSON.stringify(proj.body), /8731/, "projects: no rate");

    console.log("cost counts db passed: with costs OFF no count is hidden in expenses, drilling reports, projects, inventory expenses or the summary report; counts.totalCount and the other counts stay numbers; money stays redacted; the redaction rule is unchanged");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
