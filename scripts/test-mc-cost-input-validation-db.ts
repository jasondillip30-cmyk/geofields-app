// F-CT7b: every receipt or cost write path rejects the literal "hidden" and any non-numeric or empty cost with a 400 and a clear message instead of coercing it to 0/null and saving it
// (receipt intake commit incl. service posting, inventory movements, inventory items, expenses, requisition create). A valid typed amount is still accepted, costs ON is unchanged,
// and a rejected write never touches the stored requisition. SYNTHETIC data only.
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";

import * as costRoute from "../src/app/api/admin/cost-visibility/route";
import * as expensesApi from "../src/app/api/expenses/route";
import * as expenseById from "../src/app/api/expenses/[expenseId]/route";
import * as commitApi from "../src/app/api/inventory/receipt-intake/commit/route";
import * as itemById from "../src/app/api/inventory/items/[itemId]/route";
import * as itemsApi from "../src/app/api/inventory/items/route";
import * as movementsApi from "../src/app/api/inventory/movements/route";
import * as requisitions from "../src/app/api/requisitions/route";
import { invalidCostInputMessage } from "../src/lib/cost-input-validation";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function main() {
  assertMcTestDatabaseUrl();
  // the validator itself
  assert.equal(invalidCostInputMessage([{ label: "A", value: 12.5 }, { label: "B", value: "12.5" }, { label: "C", value: undefined }, { label: "D", value: null }, { label: "E", value: "0" }]), null, "numbers, numeric strings, absent and null pass");
  for (const bad of ["hidden", "Hidden", " HIDDEN ", "", "   ", "abc", "12abc", NaN, Infinity, {}, [], true]) assert.notEqual(invalidCostInputMessage([{ label: "Total", value: bad }]), null, `${JSON.stringify(bad)} rejected`);
  assert.match(invalidCostInputMessage([{ label: "Total", value: "hidden" }])!, /Total.*hidden.*Type the actual amount/);
  assert.equal(invalidCostInputMessage([{ label: "Total", value: "" }], { allowBlank: true }), null, "multipart forms may leave an optional field blank");
  assert.notEqual(invalidCostInputMessage([{ label: "Total", value: "hidden" }], { allowBlank: true }), null, "hidden is still rejected for forms");

  const base = new PrismaClient();
  try {
    const fx = memberFixtures(base);
    const admin = await fx.member(COMPANY_A, "ci-admin", "ADMIN");
    const manager = await fx.member(COMPANY_A, "ci-manager", "MANAGER");
    const call = async (who: string, path: string, h: (r: never, c?: never) => Promise<Response>, method = "GET", body?: unknown, ctx?: unknown) =>
      fx.json(h(fx.req(path, await fx.token(who), method, body) as never, ctx as never));

    const location = await base.inventoryLocation.create({ data: { companyId: COMPANY_A, name: "CI Store" } });
    const item = await base.inventoryItem.create({ data: { companyId: COMPANY_A, name: "CI Seal", sku: "CI-SEAL", category: "SPARE_PARTS", quantityInStock: 0, unitCost: 25, locationId: location.id } as never });
    const reqPayload = {
      schemaVersion: 1, requisitionCode: "CI-REQ-1", type: "INVENTORY_STOCK_UP", status: "APPROVED", category: "Materials", stockLocationId: location.id, notes: null,
      submittedAt: new Date().toISOString(), submittedBy: { userId: manager.id, name: "Fx", role: "MANAGER" },
      approval: { approvedAt: new Date().toISOString(), approvedBy: { userId: admin.id, name: "Fx", role: "ADMIN" }, rejectedAt: null, rejectedBy: null, rejectionReason: null, lineItemMode: "FULL_ONLY" },
      context: {}, lineItems: [{ id: "l1", description: "CI Seal", quantity: 4, estimatedUnitCost: 25, estimatedTotalCost: 100, notes: null }],
      totals: { estimatedTotalCost: 100, approvedTotalCost: 100, actualPostedCost: 0 },
      purchase: { receiptSubmissionId: null, receiptNumber: null, supplierName: null, expenseId: null, movementCount: 0, postedAt: null }
    };
    const requisition = await base.summaryReport.create({ data: { companyId: COMPANY_A, reportDate: new Date(), reportType: "PURCHASE_REQUISITION", payloadJson: JSON.stringify(reqPayload) } });
    const storedReq = async () => (await base.summaryReport.findUniqueOrThrow({ where: { id: requisition.id } })).payloadJson;
    const reqBefore = await storedReq();
    const stockCount = () => base.inventoryMovement.count();
    const movementsBefore = await stockCount();

    const commitBody = (over: { receipt?: Json; line?: Json } = {}) => ({
      requisitionId: requisition.id, receiptType: "INVENTORY_PURCHASE", receiptPurpose: "INVENTORY_PURCHASE", workflowType: "STOCK_PURCHASE", createExpense: false,
      receipt: { supplierName: "CI Supplier", receiptNumber: `CI-${Math.random().toString(36).slice(2, 8)}`, receiptDate: "2025-01-10", currency: "USD", total: 100, ...over.receipt },
      linkContext: { locationToId: location.id },
      lines: [{ description: item.name, mode: "MATCH", selectedItemId: item.id, quantity: 4, unitPrice: 25, ...over.line }]
    });
    const rejected = (res: { status: number; body: Json | null }, label: string, pattern: RegExp) => {
      assert.equal(res.status, 400, `${label}: ${res.status} ${JSON.stringify(res.body).slice(0, 200)}`);
      assert.match(String(res.body?.message), pattern, `${label}: clear message`);
    };
    const MSG = /(hidden|empty|valid number)/;

    // ---- costs OFF for Manager: the redacted value cannot be written back
    const hide = await call(admin.id, "/api/admin/cost-visibility", costRoute.PUT as never, "PUT", { role: "MANAGER", value: false, expectedValue: true, reason: "F-CT7b" });
    assert.equal(hide.status, 200, JSON.stringify(hide.body).slice(0, 200));

    const commit = (body: unknown) => call(manager.id, "/api/inventory/receipt-intake/commit", commitApi.POST as never, "POST", body);
    for (const [label, over, pattern] of [
      ["commit: receipt total hidden", { receipt: { total: "hidden" } }, /Receipt total.*hidden/],
      ["commit: receipt subtotal hidden", { receipt: { subtotal: "hidden" } }, /Receipt subtotal.*hidden/],
      ["commit: receipt tax non-numeric", { receipt: { tax: "abc" } }, /Receipt tax.*valid number/],
      ["commit: receipt total empty string", { receipt: { total: "" } }, /Receipt total.*empty/],
      ["commit: line unit price hidden", { line: { unitPrice: "hidden" } }, /Line 1 unit price.*hidden/],
      ["commit: line total hidden", { line: { lineTotal: "hidden" } }, /Line 1 line total.*hidden/],
      ["commit: line unit price empty string", { line: { unitPrice: "" } }, /Line 1 unit price.*empty/],
      ["commit: line total non-numeric", { line: { lineTotal: "12 dollars" } }, /Line 1 line total.*valid number/]
    ] as const) rejected(await commit(commitBody(over as never)), label, pattern);
    assert.equal(await storedReq(), reqBefore, "rejected commits did not touch the stored requisition");
    assert.equal(await stockCount(), movementsBefore, "rejected commits wrote no stock movement");

    // movements (JSON and multipart)
    const movement = (over: Json) => call(manager.id, "/api/inventory/movements", movementsApi.POST as never, "POST", { movementType: "ADJUSTMENT", itemId: item.id, quantity: 1, locationToId: location.id, notes: "ci", ...over });
    rejected(await movement({ unitCost: "hidden" }), "movements: unit cost hidden", /Unit cost.*hidden/);
    rejected(await movement({ totalCost: "hidden" }), "movements: total cost hidden", /Total cost.*hidden/);
    rejected(await movement({ unitCost: "" }), "movements: unit cost empty", /Unit cost.*empty/);
    rejected(await movement({ totalCost: "n/a" }), "movements: total cost non-numeric", /Total cost.*valid number/);
    const formMovement = (cost: string) => {
      const form = new FormData(); form.set("movementType", "IN"); form.set("itemId", item.id); form.set("quantity", "1"); form.set("unitCost", cost); form.set("locationToId", location.id);
      return fx.token(manager.id).then((token) => fx.json(movementsApi.POST(new (fx.req("/api/inventory/movements", token, "POST").constructor as typeof Request)("http://localhost/api/inventory/movements", { method: "POST", headers: { cookie: "gf_session=" + token, "x-forwarded-for": "192.0.2.77" }, body: form }) as never)));
    };
    rejected(await formMovement("hidden"), "movements form: hidden", /Unit cost.*hidden/);
    assert.equal(await stockCount(), movementsBefore, "rejected movements wrote nothing");

    // items
    rejected(await call(manager.id, "/api/inventory/items", itemsApi.POST as never, "POST", { name: "CI Bad", sku: "CI-BAD", category: "SPARE_PARTS", unitCost: "hidden", locationId: location.id }), "items: unitCost hidden", /unitCost.*hidden/);
    rejected(await call(manager.id, `/api/inventory/items/${item.id}`, itemById.PATCH as never, "PATCH", { unitCost: "" }, fx.params({ itemId: item.id })), "items PATCH: unitCost empty", /unitCost.*empty/);
    assert.equal((await base.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).unitCost, 25, "item unit cost not overwritten");

    // expenses
    const expenseBody = (over: Json) => ({ date: "2026-03-01", category: "Fuel", amount: 12.5, notes: "ci", ...over });
    rejected(await call(manager.id, "/api/expenses", expensesApi.POST as never, "POST", expenseBody({ amount: "hidden" })), "expenses: amount hidden", /Amount.*hidden/);
    rejected(await call(manager.id, "/api/expenses", expensesApi.POST as never, "POST", expenseBody({ amount: "" })), "expenses: amount empty", /Amount.*empty/);
    rejected(await call(manager.id, "/api/expenses/none", expenseById.PUT as never, "PUT", expenseBody({ amount: "hidden" }), fx.params({ expenseId: "none" })), "expenses PUT: amount hidden", /Amount.*hidden/);

    // requisition create
    const reqCreate = (over: Json) => call(manager.id, "/api/requisitions", requisitions.POST as never, "POST", { type: "INVENTORY_STOCK_UP", category: "Materials", stockLocationId: location.id, lineItems: [{ description: "Gasket", quantity: 3, estimatedUnitCost: 17.25 }], ...over });
    rejected(await reqCreate({ lineItems: [{ description: "Gasket", quantity: 3, estimatedUnitCost: "hidden" }] }), "requisition: line estimate hidden", /Line 1 estimated unit cost.*hidden/);
    rejected(await reqCreate({ lineItems: [{ description: "Gasket", quantity: 3, estimatedUnitCost: "" }] }), "requisition: line estimate empty", /Line 1 estimated unit cost.*empty/);
    rejected(await reqCreate({ type: "PROJECT_SERVICE", estimatedAmount: "hidden" }), "service requisition: estimate hidden", /Service estimated amount.*hidden/);

    // ---- a valid typed amount is accepted (costs still OFF: typing the actual amount is the way forward)
    const okCommit = await commit(commitBody());
    assert.equal(okCommit.status, 200, `valid typed commit accepted: ${JSON.stringify(okCommit.body).slice(0, 300)}`);
    assert.ok((await stockCount()) > movementsBefore, "the valid commit posted its stock movement");
    const okMovement = await movement({ unitCost: 5.5 });
    assert.equal(okMovement.status, 201, JSON.stringify(okMovement.body).slice(0, 200));
    const okMovementStr = await movement({ unitCost: "6.25", totalCost: "12.5" });
    assert.equal(okMovementStr.status, 201, "numeric strings are fine");
    assert.equal((await call(manager.id, "/api/inventory/items", itemsApi.POST as never, "POST", { name: "CI Good", sku: "CI-GOOD", category: "SPARE_PARTS", unitCost: 12.5, locationId: location.id })).status, 201);
    const okExpense = await call(manager.id, "/api/expenses", expensesApi.POST as never, "POST", expenseBody({}));
    assert.ok(okExpense.status === 201, `valid expense accepted: ${okExpense.status} ${JSON.stringify(okExpense.body).slice(0, 200)}`);
    const okReq = await reqCreate({});
    assert.equal(okReq.status, 201, JSON.stringify(okReq.body).slice(0, 200));

    // ---- costs ON: unchanged (same rejections, same acceptances)
    const show = await call(admin.id, "/api/admin/cost-visibility", costRoute.PUT as never, "PUT", { role: "MANAGER", value: true, expectedValue: false, reason: "F-CT7b restore" });
    assert.equal(show.status, 200, JSON.stringify(show.body).slice(0, 200));
    rejected(await movement({ unitCost: "hidden" }), "costs ON movements: hidden still rejected", /Unit cost.*hidden/);
    assert.equal((await movement({ unitCost: 7 })).status, 201, "costs ON: valid movement accepted");
    assert.equal((await reqCreate({})).status, 201, "costs ON: valid requisition accepted");

    console.log("cost input validation db passed: 'hidden', non-numeric and empty costs are rejected with a 400 on receipt commit, movements, items, expenses and requisition create; typed amounts accepted; costs ON unchanged; stored requisition untouched");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
