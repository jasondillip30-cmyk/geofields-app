// F-CT8: with costs OFF, audit before/afterValue money is redacted, including receipt-intake lineTotal
// (Scout: afterValue.lineTotal was still visible). Nested objects and arrays in those payloads are redacted too.
// Quantities, counts and ids stay visible. SYNTHETIC data only.
import assert from "node:assert/strict";
import fs from "node:fs";
import { PrismaClient } from "@prisma/client";

import * as costRoute from "../src/app/api/admin/cost-visibility/route";
import * as auditLogs from "../src/app/api/audit-logs/route";
import * as commitApi from "../src/app/api/inventory/receipt-intake/commit/route";
import * as movementsApi from "../src/app/api/inventory/movements/route";
import * as requisitions from "../src/app/api/requisitions/route";
import { isCostKey, redactCostFields } from "../src/lib/cost-visibility";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function main() {
  assertMcTestDatabaseUrl();

  // Keys used in receipt-intake / movement / requisition audit payloads, plus casings. lineTotal was the leak.
  for (const key of ["lineTotal", "line_total", "LineTotal", "LINE_TOTAL", "unitCost", "totalCost", "estimatedTotalCost", "estimatedAmount", "actualPostedCost"]) {
    assert.ok(isCostKey(key), `${key} is a cost key (fails on 4b0bc33 for lineTotal)`);
  }
  for (const key of ["quantity", "movementCount", "totalCount", "count", "previousStock", "nextStock", "stock", "litres", "movementId", "itemId", "requisitionCode", "status", "estimateCurrency"]) {
    assert.ok(!isCostKey(key), `${key} is not a cost key (counts, quantities and ids stay visible)`);
  }

  // Recursive redaction of the shapes those writes actually use, plus a nested payload the audit list must also hide.
  const receiptAfter = { movementId: "m1", itemId: "i1", quantity: 4, unitCost: 25, lineTotal: 123.45, receiptUrl: "r", traReceiptNumber: "T1" };
  assert.deepEqual(redactCostFields(receiptAfter, false), { ...receiptAfter, unitCost: "hidden", lineTotal: "hidden" }, "receipt-intake movement audit: money hidden, quantity and ids kept");
  const movementAfter = { movementId: "m2", itemId: "i2", movementType: "IN", quantity: 2, totalCost: 88.88, previousStock: 0, nextStock: 2 };
  assert.deepEqual(redactCostFields(movementAfter, false), { ...movementAfter, totalCost: "hidden" }, "movement audit: totalCost hidden, stocks and quantity kept");
  const reqAfter = { requisitionCode: "CA-1", type: "INVENTORY_STOCK_UP", status: "SUBMITTED", estimatedTotalCost: 51.75, projectId: null };
  assert.deepEqual(redactCostFields(reqAfter, false), { ...reqAfter, estimatedTotalCost: "hidden" });
  const completeAfter = { status: "POSTED", expenseId: "e1", movementCount: 1, actualPostedCost: 123.45 };
  assert.deepEqual(redactCostFields(completeAfter, false), { ...completeAfter, actualPostedCost: "hidden" }, "purchase_complete: actualPostedCost hidden, movementCount kept");
  const nested = { lines: [{ lineTotal: 99.5, line_total: 99.5, quantity: 4, unitCost: 25 }], totals: { estimatedTotalCost: 100 }, movementCount: 1, note: "ok" };
  assert.deepEqual(redactCostFields(nested, false), {
    lines: [{ lineTotal: "hidden", line_total: "hidden", quantity: 4, unitCost: "hidden" }],
    totals: { estimatedTotalCost: "hidden" },
    movementCount: 1,
    note: "ok"
  }, "nested objects and arrays in an audit payload are redacted");
  assert.deepEqual(redactCostFields(receiptAfter, true), receiptAfter, "costs ON: unchanged");

  // The write site still records lineTotal under that name (the key the list redacts).
  const commitSrc = fs.readFileSync("src/app/api/inventory/receipt-intake/commit/commit-transaction.ts", "utf8");
  assert.match(commitSrc, /after:\s*\{[\s\S]*?lineTotal:\s*line\.lineTotal/, "receipt-intake movement audit still writes after.lineTotal");
  assert.match(fs.readFileSync("src/app/api/inventory/movements/route.ts", "utf8"), /after:\s*\{[\s\S]*?totalCost,/, "movement audit still writes after.totalCost");
  assert.match(fs.readFileSync("src/app/api/audit-logs/route.ts", "utf8"), /redactCostFields\(redactAuditValueForViewer\(entry, parseAuditJson\(entry\.(before|after)ValueJson\)/, "audit list redacts before/afterValue");

  const base = new PrismaClient();
  try {
    const fx = memberFixtures(base);
    const admin = await fx.member(COMPANY_A, "ca-admin", "ADMIN");
    const manager = await fx.member(COMPANY_A, "ca-manager", "MANAGER");
    const call = async (who: string, path: string, h: (r: never) => Promise<Response>, method = "GET", body?: unknown) =>
      fx.json(h(fx.req(path, await fx.token(who), method, body) as never));

    const location = await base.inventoryLocation.create({ data: { companyId: COMPANY_A, name: "CA Store" } });
    const location2 = await base.inventoryLocation.create({ data: { companyId: COMPANY_A, name: "CA Yard" } });
    const item = await base.inventoryItem.create({ data: { companyId: COMPANY_A, name: "CA Seal", sku: "CA-SEAL", category: "SPARE_PARTS", quantityInStock: 0, unitCost: 25, locationId: location.id } as never });
    const reqPayload = {
      schemaVersion: 1, requisitionCode: "CA-REQ-1", type: "INVENTORY_STOCK_UP", status: "APPROVED", category: "Materials", stockLocationId: location.id, notes: null,
      submittedAt: new Date().toISOString(), submittedBy: { userId: manager.id, name: "Fx", role: "MANAGER" },
      approval: { approvedAt: new Date().toISOString(), approvedBy: { userId: admin.id, name: "Fx", role: "ADMIN" }, rejectedAt: null, rejectedBy: null, rejectionReason: null, lineItemMode: "FULL_ONLY" },
      context: {}, lineItems: [{ id: "l1", description: "CA Seal", quantity: 4, estimatedUnitCost: 25, estimatedTotalCost: 100, notes: null }],
      totals: { estimatedTotalCost: 100, approvedTotalCost: 100, actualPostedCost: 0 },
      purchase: { receiptSubmissionId: null, receiptNumber: null, supplierName: null, expenseId: null, movementCount: 0, postedAt: null }
    };
    const requisition = await base.summaryReport.create({ data: { companyId: COMPANY_A, reportDate: new Date(), reportType: "PURCHASE_REQUISITION", payloadJson: JSON.stringify(reqPayload) } });

    // Distinctive money so a leak is obvious (lineTotal is not quantity * unitPrice).
    const LINE_TOTAL = 123.45;
    const UNIT = 25;
    const MOVEMENT_COST = 88.88;
    const ESTIMATE = 51.75;
    const NESTED_TOTAL = 77.71;

    const commit = await call(admin.id, "/api/inventory/receipt-intake/commit", commitApi.POST as never, "POST", {
      requisitionId: requisition.id, receiptType: "INVENTORY_PURCHASE", receiptPurpose: "INVENTORY_PURCHASE", workflowType: "STOCK_PURCHASE", createExpense: false,
      receipt: { supplierName: "CA Supplier", receiptNumber: "CA-R1", receiptDate: "2025-01-10", currency: "USD", total: LINE_TOTAL },
      linkContext: { locationToId: location.id },
      lines: [{ description: item.name, mode: "MATCH", selectedItemId: item.id, quantity: 4, unitPrice: UNIT, lineTotal: LINE_TOTAL }]
    });
    assert.equal(commit.status, 200, `receipt commit: ${JSON.stringify(commit.body).slice(0, 300)}`);

    // IN is only allowed via receipt follow-up; TRANSFER hits the movements route's create audit (totalCost).
    const moved = await call(admin.id, "/api/inventory/movements", movementsApi.POST as never, "POST", {
      movementType: "TRANSFER", itemId: item.id, quantity: 2, unitCost: 44.44, totalCost: MOVEMENT_COST, locationFromId: location.id, locationToId: location2.id, notes: "ca"
    });
    assert.equal(moved.status, 201, JSON.stringify(moved.body).slice(0, 200));

    const createdReq = await call(admin.id, "/api/requisitions", requisitions.POST as never, "POST", {
      type: "INVENTORY_STOCK_UP", category: "Materials", stockLocationId: location.id, notes: "ca-req",
      lineItems: [{ description: "Gasket", quantity: 3, estimatedUnitCost: 17.25 }]
    });
    assert.equal(createdReq.status, 201, JSON.stringify(createdReq.body).slice(0, 200));
    assert.equal(createdReq.body?.data?.totals?.estimatedTotalCost, ESTIMATE);
    const createdCode = createdReq.body?.data?.requisitionCode as string;
    assert.equal(typeof createdCode, "string");

    await base.auditLog.create({
      data: {
        companyId: COMPANY_A,
        module: "inventory",
        entityType: "receipt_intake_nested",
        entityId: "ca-nested-1",
        action: "inspect",
        actorName: "T",
        afterValueJson: JSON.stringify({
          lines: [{ lineTotal: NESTED_TOTAL, quantity: 4, unitCost: UNIT }],
          totals: { estimatedTotalCost: NESTED_TOTAL, movementCount: 2 },
          movementCount: 2,
          note: "keep"
        })
      }
    });

    const findAfter = (feed: Json | null, pred: (row: Json) => boolean, label = "expected audit row") => {
      const rows = (feed?.data as Json[] | undefined) || [];
      const row = rows.find(pred);
      assert.ok(row, `${label} missing; got ${JSON.stringify(rows.map((r) => ({ action: r.action, entityType: r.entityType, afterValue: r.afterValue }))).slice(0, 800)}`);
      return row!.afterValue as Json;
    };

    // Control: costs ON, Manager sees the real figures (default ON).
    const onReceipt = await call(manager.id, "/api/audit-logs?entityType=inventory_movement&action=create&limit=50", auditLogs.GET as never);
    assert.equal(onReceipt.status, 200, JSON.stringify(onReceipt.body).slice(0, 200));
    const onLine = findAfter(onReceipt.body, (row) => row.afterValue?.lineTotal === LINE_TOTAL);
    assert.equal(onLine.unitCost, UNIT);
    assert.equal(onLine.quantity, 4);
    const onMove = findAfter(onReceipt.body, (row) => row.afterValue?.totalCost === MOVEMENT_COST);
    assert.equal(onMove.quantity, 2);
    const onReq = await call(manager.id, "/api/audit-logs?entityType=purchase_requisition&limit=50", auditLogs.GET as never);
    assert.equal(onReq.status, 200);
    const onSubmit = findAfter(onReq.body, (row) => row.action === "submit" && row.afterValue?.estimatedTotalCost === ESTIMATE);
    assert.equal(onSubmit.status, "SUBMITTED");
    const onPosted = findAfter(onReq.body, (row) => row.action === "purchase_complete");
    assert.equal(onPosted.actualPostedCost, LINE_TOTAL);
    assert.equal(onPosted.movementCount, 1);
    const onNested = await call(manager.id, "/api/audit-logs?entityType=receipt_intake_nested", auditLogs.GET as never);
    assert.equal(onNested.body!.data[0].afterValue.lines[0].lineTotal, NESTED_TOTAL);

    const hide = await call(admin.id, "/api/admin/cost-visibility", costRoute.PUT as never, "PUT", { role: "MANAGER", value: false, expectedValue: true, reason: "F-CT8 audit redaction" });
    assert.equal(hide.status, 200, JSON.stringify(hide.body).slice(0, 200));

    const offReceipt = await call(manager.id, "/api/audit-logs?entityType=inventory_movement&action=create&limit=50", auditLogs.GET as never);
    assert.equal(offReceipt.status, 200, JSON.stringify(offReceipt.body).slice(0, 200));
    const leaked = JSON.stringify(offReceipt.body);
    assert.doesNotMatch(leaked, /123\.45|88\.88|44\.44/, "movement audit feed must not include the stored money");
    const offLine = findAfter(offReceipt.body, (row) => row.afterValue?.quantity === 4 && row.afterValue?.itemId === item.id);
    assert.equal(offLine.lineTotal, "hidden", "receipt-intake audit: afterValue.lineTotal hidden (the 4b0bc33 leak)");
    assert.equal(offLine.unitCost, "hidden", "receipt-intake audit: afterValue.unitCost hidden");
    assert.equal(offLine.quantity, 4, "receipt-intake audit: quantity stays a number");
    assert.equal(offLine.itemId, item.id);
    assert.equal(typeof offLine.movementId, "string");
    const offMove = findAfter(offReceipt.body, (row) => row.afterValue?.quantity === 2 && row.afterValue?.previousStock !== undefined);
    assert.equal(offMove.totalCost, "hidden", "movement audit: afterValue.totalCost hidden");
    assert.equal(offMove.quantity, 2);
    assert.equal(typeof offMove.previousStock, "number");
    assert.equal(typeof offMove.nextStock, "number");

    const offReq = await call(manager.id, "/api/audit-logs?entityType=purchase_requisition&limit=50", auditLogs.GET as never);
    assert.equal(offReq.status, 200);
    assert.doesNotMatch(JSON.stringify(offReq.body), /51\.75|123\.45/, "requisition audit feed must not include the stored money");
    const offSubmitExact = findAfter(offReq.body, (row) => row.action === "submit" && row.afterValue?.requisitionCode === createdCode);
    assert.equal(offSubmitExact.estimatedTotalCost, "hidden");
    assert.equal(offSubmitExact.status, "SUBMITTED");
    const offPosted = findAfter(offReq.body, (row) => row.action === "purchase_complete");
    assert.equal(offPosted.actualPostedCost, "hidden");
    assert.equal(offPosted.movementCount, 1, "purchase_complete: movementCount stays a number");
    assert.equal(offPosted.status, onPosted.status);

    const offNested = await call(manager.id, "/api/audit-logs?entityType=receipt_intake_nested", auditLogs.GET as never);
    assert.equal(offNested.status, 200);
    const nestedAfter = offNested.body!.data[0].afterValue;
    assert.equal(nestedAfter.lines[0].lineTotal, "hidden", "nested array lineTotal hidden");
    assert.equal(nestedAfter.lines[0].unitCost, "hidden");
    assert.equal(nestedAfter.lines[0].quantity, 4);
    assert.equal(nestedAfter.totals.estimatedTotalCost, "hidden");
    assert.equal(nestedAfter.totals.movementCount, 2, "a count nested next to money stays a number");
    assert.equal(nestedAfter.movementCount, 2);
    assert.equal(nestedAfter.note, "keep");
    assert.doesNotMatch(JSON.stringify(offNested.body), /77\.71/, "nested audit feed must not include the stored money");

    // Admin (costs still ON) still sees the figures.
    const adminLineFeed = await call(admin.id, "/api/audit-logs?entityType=inventory_movement&action=create&limit=50", auditLogs.GET as never);
    const adminLine = findAfter(adminLineFeed.body, (row) => row.afterValue?.lineTotal === LINE_TOTAL);
    assert.equal(adminLine.unitCost, UNIT);

    console.log("cost audit redaction db passed: with costs OFF, receipt-intake lineTotal, movement totalCost and requisition estimated/posted costs are hidden in audit before/afterValue (including nested objects and arrays); quantities, counts and ids stay visible");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
