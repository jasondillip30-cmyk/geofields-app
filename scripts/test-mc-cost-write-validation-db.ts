// F-CT7c: (1) a blank optional cost on a multipart movement or expense is stored as null, never 0; (2) the same cost-input check (invalidCostInputMessage) now guards the project
// billing rate writes (project create/update, commercials, rate lines), drilling report money fields and budget plan writes: "hidden", non-numeric and empty values answer 400, absent or null
// follows each route's own rules, a valid typed amount is accepted, and nothing stored is overwritten by a rejected write. SYNTHETIC data only.
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";

import * as budgetPlanById from "../src/app/api/budgets/plans/[planId]/route";
import * as budgetPlans from "../src/app/api/budgets/plans/route";
import * as drillById from "../src/app/api/drilling-reports/[reportId]/route";
import * as drills from "../src/app/api/drilling-reports/route";
import * as expensesApi from "../src/app/api/expenses/route";
import * as movementsApi from "../src/app/api/inventory/movements/route";
import * as commercials from "../src/app/api/projects/[projectId]/commercials/route";
import * as projectById from "../src/app/api/projects/[projectId]/route";
import * as projectsApi from "../src/app/api/projects/route";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    const fx = memberFixtures(base);
    const admin = await fx.member(COMPANY_A, "cw-admin", "ADMIN");
    const call = async (path: string, h: (r: never, c?: never) => Promise<Response>, method = "GET", body?: unknown, ctx?: unknown) =>
      fx.json(h(fx.req(path, await fx.token(admin.id), method, body) as never, ctx as never));
    const form = async (path: string, h: (r: never) => Promise<Response>, fields: Record<string, string>) => {
      const data = new FormData();
      for (const [k, v] of Object.entries(fields)) data.set(k, v);
      const token = await fx.token(admin.id);
      return fx.json(h(new NextRequest("http://localhost" + path, { method: "POST", headers: { cookie: "gf_session=" + token, "x-forwarded-for": "192.0.2.201" }, body: data }) as never));
    };
    const rejected = (res: { status: number; body: Json | null }, label: string, pattern: RegExp) => {
      assert.equal(res.status, 400, `${label}: ${res.status} ${JSON.stringify(res.body).slice(0, 200)}`);
      assert.match(String(res.body?.message), pattern, `${label}: clear message`);
    };

    const location = await base.inventoryLocation.create({ data: { companyId: COMPANY_A, name: "CW Store" } });
    const location2 = await base.inventoryLocation.create({ data: { companyId: COMPANY_A, name: "CW Store 2" } });
    let skuCounter = 0;
    // each transfer gets its own fresh item (a transfer moves the item to the second location)
    const newItem = (unitCost: number) => base.inventoryItem.create({ data: { companyId: COMPANY_A, name: `CW Item ${++skuCounter}`, sku: `CW-${skuCounter}`, category: "SPARE_PARTS", quantityInStock: 10, unitCost, locationId: location.id } as never });

    // ---- (1) blank optional cost: null, never 0
    const movementFields = (itemId: string, over: Record<string, string> = {}) => ({ movementType: "TRANSFER", itemId, quantity: "1", unitCost: "", totalCost: "", locationFromId: location.id, locationToId: location2.id, notes: "cw", ...over });
    const lastMovement = (itemId: string) => base.inventoryMovement.findFirstOrThrow({ where: { itemId } });
    const unpriced = await newItem(0);
    const blank = await form("/api/inventory/movements", movementsApi.POST as never, movementFields(unpriced.id));
    assert.equal(blank.status, 201, JSON.stringify(blank.body).slice(0, 300));
    const blankRow = await lastMovement(unpriced.id);
    assert.equal(blankRow.unitCost, null, "multipart movement, blank cost, item without a cost: unitCost stored as null, not 0");
    assert.equal(blankRow.totalCost, null, "multipart movement, blank cost, item without a cost: totalCost stored as null, not 0");
    const unpriced2 = await newItem(0);
    const jsonBlank = await call("/api/inventory/movements", movementsApi.POST as never, "POST", { movementType: "TRANSFER", itemId: unpriced2.id, quantity: 1, unitCost: null, totalCost: null, locationFromId: location.id, locationToId: location2.id });
    assert.equal(jsonBlank.status, 201, JSON.stringify(jsonBlank.body).slice(0, 300));
    const jsonBlankRow = await lastMovement(unpriced2.id);
    assert.equal(jsonBlankRow.unitCost, null, "JSON null cost: stored as null too"); assert.equal(jsonBlankRow.totalCost, null);
    // an item with a known cost keeps costing a blank movement at that cost (valuation), a typed cost is stored as typed, a typed 0 stays 0
    const priced = await newItem(25);
    assert.equal((await form("/api/inventory/movements", movementsApi.POST as never, movementFields(priced.id, { quantity: "2" }))).status, 201);
    const pricedRow = await lastMovement(priced.id);
    assert.equal(pricedRow.unitCost, 25); assert.equal(pricedRow.totalCost, 50);
    const typedItem = await newItem(25);
    assert.equal((await form("/api/inventory/movements", movementsApi.POST as never, movementFields(typedItem.id, { unitCost: "7.5", totalCost: "15" }))).status, 201);
    const typedRow = await lastMovement(typedItem.id);
    assert.equal(typedRow.unitCost, 7.5); assert.equal(typedRow.totalCost, 15);
    const zeroItem = await newItem(0);
    assert.equal((await form("/api/inventory/movements", movementsApi.POST as never, movementFields(zeroItem.id, { unitCost: "0", totalCost: "0" }))).status, 201);
    const zeroRow = await lastMovement(zeroItem.id);
    assert.equal(zeroRow.unitCost, 0, "a typed 0 is stored as typed"); assert.equal(zeroRow.totalCost, 0);
    rejected(await form("/api/inventory/movements", movementsApi.POST as never, movementFields((await newItem(25)).id, { unitCost: "hidden" })), "multipart movement hidden", /Unit cost.*hidden/);

    const expenseFields = (over: Record<string, string> = {}) => ({ date: "2026-03-01", category: "Fuel", amount: "12.5", quantity: "", unitCost: "", notes: "cw", ...over });
    const expense = await form("/api/expenses", expensesApi.POST as never, expenseFields());
    assert.equal(expense.status, 201, JSON.stringify(expense.body).slice(0, 300));
    const expenseRow = await base.expense.findFirstOrThrow({ where: { notes: "cw", amount: 12.5 } });
    assert.equal(expenseRow.unitCost, null, "multipart expense, blank unit cost: stored as null, not 0");
    assert.equal(expenseRow.quantity, null, "multipart expense, blank quantity: stored as null, not 0");
    const jsonExpense = await call("/api/expenses", expensesApi.POST as never, "POST", { date: "2026-03-02", category: "Fuel", amount: 13.5, notes: "cw-json", quantity: null, unitCost: null });
    assert.equal(jsonExpense.status, 201, JSON.stringify(jsonExpense.body).slice(0, 300));
    const jsonRow = await base.expense.findFirstOrThrow({ where: { notes: "cw-json" } });
    assert.equal(jsonRow.unitCost, null); assert.equal(jsonRow.quantity, null);
    rejected(await form("/api/expenses", expensesApi.POST as never, expenseFields({ amount: "hidden" })), "multipart expense hidden", /Amount.*hidden/);
    // a blank amount is no amount: the route's own rule answers (never an expense of 0)
    const noAmount = await form("/api/expenses", expensesApi.POST as never, expenseFields({ amount: "", notes: "cw-noamount" }));
    assert.equal(noAmount.status, 400, "blank amount, no quantity x unit cost: 400 by the route's own rule");
    assert.equal(await base.expense.count({ where: { notes: "cw-noamount" } }), 0);

    // ---- (2) project billing rates, drilling money fields, budget plans
    const client = await base.client.create({ data: { companyId: COMPANY_A, name: "CW Co" } });
    const rig = await base.rig.create({ data: { companyId: COMPANY_A, rigCode: "CW-RIG", model: "m", serialNumber: "cw-1", status: "ACTIVE" } as never });
    const project = await base.project.create({ data: { companyId: COMPANY_A, clientId: client.id, name: "CW Pit", location: "L", startDate: new Date("2020-01-01"), status: "ACTIVE", assignedRigId: rig.id, contractType: "PER_METER", contractRatePerM: 55.5 } as never });
    await base.projectBillingRateItem.create({ data: { companyId: COMPANY_A, projectId: project.id, itemCode: "METER_DRILLED", label: "Drilled meters", unit: "meter", unitRate: 55.5 } as never });
    const storedProject = () => base.project.findUniqueOrThrow({ where: { id: project.id } });
    const projectBefore = await storedProject();

    const commercialsPath = `/api/projects/${project.id}/commercials`;
    const putCommercials = (body: Json) => call(commercialsPath, commercials.PUT as never, "PUT", { contractType: "PER_METER", contractRatePerM: 60, ...body }, fx.params({ projectId: project.id }));
    rejected(await putCommercials({ contractRatePerM: "hidden" }), "commercials: rate hidden", /Contract rate per meter.*hidden/);
    rejected(await putCommercials({ contractRatePerM: "" }), "commercials: rate empty", /Contract rate per meter.*empty/);
    rejected(await putCommercials({ contractDayRate: "abc" }), "commercials: day rate non-numeric", /Contract day rate.*valid number/);
    rejected(await putCommercials({ contractLumpSumValue: "hidden" }), "commercials: lump sum hidden", /Contract lump-sum value.*hidden/);
    assert.equal((await storedProject()).contractRatePerM, projectBefore.contractRatePerM, "rejected commercials write changed nothing");
    const okCommercials = await putCommercials({ contractRatePerM: "61.25" });
    assert.equal(okCommercials.status, 200, JSON.stringify(okCommercials.body).slice(0, 300));
    assert.equal((await storedProject()).contractRatePerM, 61.25, "a valid typed rate is accepted");

    const projectPut = (body: Json) => call(`/api/projects/${project.id}`, projectById.PUT as never, "PUT", { name: "CW Pit", clientId: client.id, location: "L", startDate: "2020-01-01", contractType: "PER_METER", contractRatePerM: 61.25, ...body }, fx.params({ projectId: project.id }));
    rejected(await projectPut({ contractRatePerM: "hidden" }), "project PUT: rate hidden", /Contract rate per meter.*hidden/);
    rejected(await projectPut({ billingRateItems: [{ itemCode: "METER_DRILLED", label: "Drilled meters", unit: "meter", unitRate: "hidden" }] }), "project PUT: rate line hidden", /Billing line 1 rate.*hidden/);
    rejected(await projectPut({ billingRateItems: [{ itemCode: "METER_DRILLED", label: "Drilled meters", unit: "meter", unitRate: "" }] }), "project PUT: rate line empty", /Billing line 1 rate.*empty/);
    assert.equal((await base.projectBillingRateItem.findFirstOrThrow({ where: { projectId: project.id } })).unitRate, 55.5, "rate line not overwritten by a rejected write");
    const projectPost = (body: Json) => call("/api/projects", projectsApi.POST as never, "POST", { name: "CW New", clientId: client.id, location: "L", startDate: "2026-01-01", contractType: "PER_METER", contractRatePerM: 40, ...body });
    rejected(await projectPost({ contractDayRate: "hidden" }), "project POST: day rate hidden", /Contract day rate.*hidden/);
    rejected(await projectPost({ billingRateItems: [{ itemCode: "METER_DRILLED", label: "Drilled meters", unit: "meter", unitRate: "n/a" }] }), "project POST: rate line non-numeric", /Billing line 1 rate.*valid number/);
    assert.equal(await base.project.count({ where: { name: "CW New" } }), 0, "rejected project create saved nothing");
    const okPost = await projectPost({ billingRateItems: [{ itemCode: "METER_DRILLED", label: "Drilled meters", unit: "meter", unitRate: 40 }] });
    assert.ok(okPost.status === 201 || okPost.status === 200, `valid project create accepted: ${okPost.status} ${JSON.stringify(okPost.body).slice(0, 200)}`);

    // drilling report money fields
    const reportBody = (over: Json = {}) => ({ date: "2026-03-01", projectId: project.id, rigId: rig.id, holeNumber: "CW-H1", areaLocation: "North", fromMeter: 0, toMeter: 10, totalMetersDrilled: 10, workHours: 5, shift: "DAY", billableLines: [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 10 }], ...over });
    rejected(await call("/api/drilling-reports", drills.POST as never, "POST", reportBody({ billableAmount: "hidden" })), "drilling POST: billableAmount hidden", /Billable amount.*hidden/);
    rejected(await call("/api/drilling-reports", drills.POST as never, "POST", reportBody({ billableLines: [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 10, unitRate: "" }] })), "drilling POST: line rate empty", /Billable line 1 unit rate.*empty/);
    rejected(await call("/api/drilling-reports", drills.POST as never, "POST", reportBody({ billableLines: [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 10, amount: "abc" }] })), "drilling POST: line amount non-numeric", /Billable line 1 amount.*valid number/);
    assert.equal(await base.drillReport.count(), 0, "rejected drilling writes saved nothing");
    const okReport = await call("/api/drilling-reports", drills.POST as never, "POST", reportBody());
    assert.equal(okReport.status, 201, JSON.stringify(okReport.body).slice(0, 300));
    const reportId = okReport.body!.data.id as string;
    const reportBefore = await base.drillReport.findUniqueOrThrow({ where: { id: reportId } });
    rejected(await call(`/api/drilling-reports/${reportId}`, drillById.PATCH as never, "PATCH", reportBody({ calculatedBillableAmount: "hidden" }), fx.params({ reportId })), "drilling PATCH: calculated amount hidden", /Calculated billable amount.*hidden/);
    assert.equal((await base.drillReport.findUniqueOrThrow({ where: { id: reportId } })).billableAmount, reportBefore.billableAmount, "billable amount not overwritten");

    // budget plans (finance:edit)
    const planBody = (over: Json = {}) => ({ scopeType: "RIG", rigId: rig.id, name: "CW Plan", amount: 1000, periodStart: "2026-01-01", periodEnd: "2026-12-31", ...over });
    rejected(await call("/api/budgets/plans", budgetPlans.POST as never, "POST", planBody({ amount: "hidden" })), "budget POST: amount hidden", /amount.*hidden/);
    rejected(await call("/api/budgets/plans", budgetPlans.POST as never, "POST", planBody({ amount: "" })), "budget POST: amount empty", /amount.*empty/);
    assert.equal(await base.budgetPlan.count(), 0, "rejected budget writes saved nothing");
    const okPlan = await call("/api/budgets/plans", budgetPlans.POST as never, "POST", planBody());
    assert.ok(okPlan.status === 201 || okPlan.status === 200, `valid plan accepted: ${okPlan.status} ${JSON.stringify(okPlan.body).slice(0, 200)}`);
    const planId = (okPlan.body!.data ?? okPlan.body!).id as string;
    rejected(await call(`/api/budgets/plans/${planId}`, budgetPlanById.PATCH as never, "PATCH", { amount: "hidden" }, fx.params({ planId })), "budget PATCH: amount hidden", /amount.*hidden/);
    assert.equal((await base.budgetPlan.findUniqueOrThrow({ where: { id: planId } })).amount, 1000, "plan amount not overwritten");
    const okPatch = await call(`/api/budgets/plans/${planId}`, budgetPlanById.PATCH as never, "PATCH", { amount: "1500" }, fx.params({ planId }));
    assert.equal(okPatch.status, 200, JSON.stringify(okPatch.body).slice(0, 200));

    console.log("cost write validation db passed: blank optional costs stored as null (multipart and JSON), and project rate, commercials, rate-line, drilling money and budget plan writes reject hidden/non-numeric/empty with a 400, valid amounts accepted");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
