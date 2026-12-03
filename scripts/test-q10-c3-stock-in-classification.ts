// Q10 / Bore C3 (Scout C3 FAIL): a stock-IN purchase is stock replenishment even when it carries a
// maintenance or breakdown link, so it is never counted as project cost next to the later stock OUT.
import assert from "node:assert/strict";
import { classifyApprovedSpendRows, type ApprovedMovementRowInput } from "../src/lib/approved-spend-classification";
import { buildProjectExpensePolicySummary } from "../src/lib/project-expense-policy";

const expense = (id: string, amount: number) => ({
  id, date: "2026-11-30T00:00:00.000Z", amount, category: "Spare Parts", subcategory: null, entrySource: "INVENTORY",
  notes: null, projectId: "project-1", rigId: "rig-2"
});
const movement = (id: string, expenseId: string, movementType: ApprovedMovementRowInput["movementType"], links: Partial<ApprovedMovementRowInput> = {}) => ({
  id, expenseId, movementType, maintenanceRequestId: null, breakdownReportId: null, projectId: "project-1", rigId: "rig-2", ...links
});

const rows = classifyApprovedSpendRows({
  expenses: [expense("in-plain", 100), expense("in-maint", 1000), expense("in-maint-2", 500), expense("in-breakdown", 300), expense("out-maint", 400), expense("maint-direct", 70)],
  movements: [
    movement("m1", "in-plain", "IN"),
    movement("m2", "in-maint", "IN", { maintenanceRequestId: "mr-1" }),
    movement("m3", "in-maint-2", "IN", { maintenanceRequestId: "mr-1" }),
    movement("m4", "in-breakdown", "IN", { breakdownReportId: "br-1" }),
    movement("m5", "out-maint", "OUT", { maintenanceRequestId: "mr-1" })
  ],
  usageContexts: [{ approvedMovementId: "m5", maintenanceRequestId: "mr-1", breakdownReportId: null, reasonType: "MAINTENANCE" }],
  requisitionContexts: [{
    expenseId: "maint-direct", requisitionCode: "REQ-GF5", type: "MAINTENANCE_PURCHASE", liveProjectSpendType: null,
    projectId: "project-1", rigId: "rig-2", maintenanceRequestId: "mr-1", breakdownReportId: null
  }],
  maintenanceContexts: [{ id: "mr-1", breakdownReportId: null }],
  receiptContexts: []
});
const bucket = (id: string) => rows.find((row) => row.expenseId === id)?.purposeBucket;
assert.equal(bucket("in-plain"), "STOCK_REPLENISHMENT");
assert.equal(bucket("in-maint"), "STOCK_REPLENISHMENT", "maintenance-linked stock-IN must be stock replenishment");
assert.equal(bucket("in-maint-2"), "STOCK_REPLENISHMENT");
assert.equal(bucket("in-breakdown"), "STOCK_REPLENISHMENT", "breakdown-linked stock-IN must be stock replenishment");
// The issue (OUT) and direct maintenance purchases still count as maintenance cost, with their link kept.
assert.equal(bucket("out-maint"), "MAINTENANCE_COST");
assert.equal(bucket("maint-direct"), "MAINTENANCE_COST");
assert.equal(rows.find((row) => row.expenseId === "in-maint")?.maintenanceRequestId, "mr-1", "traceability keeps the link");

// Scout's C3 numbers: 1,000 + 500 bought into stock, 400 issued -> project cost 400 (+70 direct).
const policy = buildProjectExpensePolicySummary(rows);
assert.equal(policy.total, 470);
assert.equal(policy.excludedStockReplenishmentTotal, 1900);
console.log("Q10 C3 classification passed: linked stock-IN is stock replenishment; only the issue counts as project cost.");
