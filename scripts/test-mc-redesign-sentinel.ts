// Redesign A rework, Sentinel review of slice 1 (geofields-team/reviews/redesign-a-slice1-sentinel.md):
//  S1  totalCostPerMeter, income, netCashFlow and totalProfit are cost keys (so omitCostFields / redactCostFields can never miss them).
//  S2  /spending/profit has a SERVER page guard: requirePagePermission("finance:view") in a server page.tsx (the client AccessGate stays as well).
//  R1  GET /api/drilling-summaries returns billableAmount / billableBasis only to a role with finance:view AND costs ON: Field or Staff with the
//      cost toggle ON get no money keys. Local disposable Postgres, synthetic rows only.
import assert from "node:assert/strict";
import fs from "node:fs";
import { PrismaClient, type UserRole } from "@prisma/client";

import * as costRoute from "../src/app/api/admin/cost-visibility/route";
import * as summariesApi from "../src/app/api/drilling-summaries/route";
import { isCostKey, omitCostFields, redactCostFields } from "../src/lib/cost-visibility";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function main() {
  // ---- S1 ----
  for (const key of ["totalCostPerMeter", "income", "netCashFlow", "totalProfit", "total_cost_per_meter", "net_cash_flow", "TotalProfit"]) {
    assert.equal(isCostKey(key), true, `S1: ${key} is a cost key`);
  }
  const s1 = { metres: 12, totalCostPerMeter: 41.5, income: 900, netCashFlow: 300, totalProfit: 250, nested: [{ totalProfit: 1, hole: "H" }] };
  assert.deepEqual(omitCostFields(s1, false), { metres: 12, nested: [{ hole: "H" }] }, "S1: omitted for roles without finance:view");
  const r = redactCostFields(s1, false) as Json;
  assert.deepEqual([r.totalCostPerMeter, r.income, r.netCashFlow, r.totalProfit, r.metres], ["hidden", "hidden", "hidden", "hidden", 12], "S1: hidden for costs OFF");
  for (const key of ["metres", "totalMetersDrilled", "workHours", "count", "holeNumber"]) assert.equal(isCostKey(key), false, `${key} is not money`);

  // ---- S2 (static: the guard must run on the server before any client code) ----
  const page = fs.readFileSync("src/app/spending/profit/page.tsx", "utf8");
  assert.doesNotMatch(page.split("\n").slice(0, 3).join("\n"), /^["']use client["']/m, "S2: profit page.tsx is a server component");
  assert.match(page, /await requirePagePermission\(\s*"finance:view"\s*\)/, "S2: server page guard on finance:view");
  assert.ok(page.indexOf("requirePagePermission(") < page.indexOf("return"), "S2: the guard runs before anything renders");

  // ---- R1 ----
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    const fx = memberFixtures(base);
    const roles: UserRole[] = ["ADMIN", "MANAGER", "FIELD", "STAFF"];
    const users = Object.fromEntries(await Promise.all(roles.map(async (role) => [role, await fx.member(COMPANY_A, `rds-${role.toLowerCase()}`, role)] as const))) as unknown as Record<UserRole, { id: string }>;
    const get = async (userId: string) => fx.json(summariesApi.GET(fx.req("/api/drilling-summaries", await fx.token(userId)) as never, { params: Promise.resolve({}) } as never));
    const put = async (role: UserRole, value: boolean, expectedValue: boolean) =>
      fx.json(costRoute.PUT(fx.req("/api/admin/cost-visibility", await fx.token(users.ADMIN.id), "PUT", { role, value, expectedValue, reason: "sentinel R1 test" }) as never, { params: Promise.resolve({}) } as never));

    const client = await base.client.create({ data: { companyId: COMPANY_A, name: "Sentinel R1 Co" } });
    const project = await base.project.create({ data: { companyId: COMPANY_A, clientId: client.id, name: "Sentinel R1 Pit", location: "L", startDate: new Date("2020-01-01"), status: "ACTIVE" } as never });
    await base.drillingSummary.create({ data: { companyId: COMPANY_A, projectId: project.id, workDate: new Date("2021-03-04"), holeNumber: "R1-H1", metres: "10", workHours: "5", billableAmount: "6123.45", billableBasis: "PER_METER", entrySource: "IMPORT", importBatchId: "t", sourceRef: "t", naturalKey: "r1-1" } as never });
    const MONEY = /6123\.45|PER_METER/;

    const noMoney = (body: Json, who: string) => {
      assert.ok(Array.isArray(body.data) && body.data.length > 0, `${who}: rows returned`);
      assert.ok(body.data.every((row: Json) => !("billableAmount" in row) && !("billableBasis" in row)), `${who}: no billable keys`);
      assert.doesNotMatch(JSON.stringify(body), MONEY, `${who}: no money figure`);
      assert.equal(body.data[0].metres, "10.00", `${who}: metres stay`);
    };

    // Field and Staff with costs ON (the toggle never grants finance:view)
    assert.equal((await put("FIELD", true, false)).status, 200);
    assert.equal((await put("STAFF", true, false)).status, 200);
    for (const role of ["FIELD", "STAFF"] as const) {
      const res = await get(users[role].id);
      assert.equal(res.status, 200, `${role}: still allowed to list (drilling:view)`);
      noMoney(res.body!, `${role} + costs ON`);
      assert.equal(res.body!.costsVisible, false, `${role}: costsVisible is false without finance:view`);
    }
    // Admin costs ON: shown
    const admin = await get(users.ADMIN.id);
    assert.equal(admin.body!.costsVisible, true);
    assert.equal(admin.body!.data.find((row: Json) => row.holeNumber === "R1-H1").billableAmount, "6123.45", "Admin + costs ON sees the amount");
    // Manager costs OFF: not shown
    assert.equal((await put("MANAGER", false, true)).status, 200);
    noMoney((await get(users.MANAGER.id)).body!, "MANAGER + costs OFF");
    console.log("redesign sentinel S1/S2/R1: ok");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
