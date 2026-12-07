import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  classifyApprovedSpendRows,
  type ApprovedMovementRowInput,
  type ApprovedRequisitionContextRowInput
} from "../src/lib/approved-spend-classification";

const expense = (id: string, amount: number) => ({
  id,
  date: "2026-11-30T00:00:00.000Z",
  amount,
  category: "Spare Parts",
  subcategory: null,
  entrySource: "INVENTORY",
  notes: null,
  projectId: "project-1",
  rigId: "rig-2"
});

const movement = (
  id: string,
  expenseId: string,
  movementType: ApprovedMovementRowInput["movementType"],
  links: Partial<Pick<ApprovedMovementRowInput, "maintenanceRequestId" | "breakdownReportId">>
) => ({
  id, expenseId, movementType, projectId: "project-1", rigId: "rig-2",
  maintenanceRequestId: null, breakdownReportId: null, ...links
});

const stockUp = (expenseId: string, maintenanceRequestId: string): ApprovedRequisitionContextRowInput => ({
  expenseId, requisitionCode: `REQ-${expenseId}`, type: "INVENTORY_STOCK_UP", liveProjectSpendType: null,
  projectId: "project-1", rigId: "rig-2", maintenanceRequestId, breakdownReportId: null
});

async function main() {
  const failures = {
    "Item 2 classifier": 0,
    "GEV-95 regression": 0,
    "Item 1 helper": 0
  };

  function check(section: keyof typeof failures, label: string, assertion: () => void) {
    try {
      assertion();
      console.log(`PASS [${section}] ${label}`);
    } catch (error) {
      failures[section]++;
      console.log(`FAIL [${section}] ${label}: ${error instanceof Error ? error.message : error}`);
    }
  }

  const breakdown = { breakdownReportId: "bd-alpha" };
  const maintenance = { maintenanceRequestId: "mr-pump" };
  const rows = classifyApprovedSpendRows({
    expenses: [
      expense("bd-in-1", 1000),
      expense("bd-in-2", 300),
      expense("bd-in-3", 600),
      expense("bd-in-4", 500),
      expense("bd-out-1", 400),
      expense("bd-out-2", 150),
      expense("maintenance-in", 200),
      expense("maintenance-out", 75)
    ],
    movements: [
      movement("m1", "bd-in-1", "IN", breakdown),
      movement("m2", "bd-in-2", "IN", breakdown),
      movement("m3", "bd-in-3", "IN", breakdown),
      movement("m4", "bd-in-4", "IN", breakdown),
      movement("m5", "bd-out-1", "OUT", breakdown),
      movement("m6", "bd-out-2", "OUT", breakdown),
      movement("m7", "maintenance-in", "IN", maintenance),
      movement("m8", "maintenance-out", "OUT", maintenance)
    ],
    maintenanceContexts: [{ id: "mr-pump", breakdownReportId: null }],
    usageContexts: [],
    requisitionContexts: [],
    receiptContexts: []
  });

  const otherRows = classifyApprovedSpendRows({
    expenses: [
      expense("mixed-maintenance", 80),
      expense("mixed-breakdown", 90),
      expense("stock-up-transfer", 110),
      expense("stock-receipt-adjustment", 120),
      expense("stock-up-no-movements", 130)
    ],
    movements: [
      movement("m9", "mixed-maintenance", "IN", maintenance),
      movement("m10", "mixed-maintenance", "OUT", maintenance),
      movement("m11", "mixed-breakdown", "OUT", breakdown),
      movement("m12", "mixed-breakdown", "IN", breakdown),
      movement("m13", "stock-up-transfer", "TRANSFER", maintenance),
      movement("m14", "stock-receipt-adjustment", "ADJUSTMENT", breakdown)
    ],
    requisitionContexts: [
      stockUp("stock-up-transfer", "mr-pump"),
      stockUp("stock-up-no-movements", "mr-pump")
    ],
    receiptContexts: [
      { expenseId: "stock-receipt-adjustment", receiptTag: "STOCK", maintenanceRequestId: null, ...breakdown }
    ],
    maintenanceContexts: [{ id: "mr-pump", breakdownReportId: null }],
    usageContexts: []
  });

  const buckets = new Map([...rows, ...otherRows].map((row) => [row.expenseId, row.purposeBucket]));
  const bucketCases = [
    ["Item 2 classifier", "mixed-maintenance", "MAINTENANCE_COST"],
    ["Item 2 classifier", "mixed-breakdown", "BREAKDOWN_COST"],
    ["Item 2 classifier", "stock-up-transfer", "MAINTENANCE_COST"],
    ["Item 2 classifier", "stock-receipt-adjustment", "BREAKDOWN_COST"],
    ["GEV-95 regression", "maintenance-in", "STOCK_REPLENISHMENT"],
    ["GEV-95 regression", "stock-up-no-movements", "STOCK_REPLENISHMENT"],
    ["GEV-95 regression", "maintenance-out", "MAINTENANCE_COST"]
  ] as const;
  for (const [section, id, expected] of bucketCases) {
    check(section, id, () => assert.equal(buckets.get(id), expected));
  }

  let helper;
  try {
    helper = await import("../src/lib/cost-tracking-maintenance-breakdown");
  } catch (error) {
    failures["Item 1 helper"]++;
    const message = error instanceof Error ? error.message : String(error);
    const missing = /Cannot find module ['"][^'"]*\/cost-tracking-maintenance-breakdown['"]/.test(message);
    console.log(`FAIL [Item 1 helper] ${missing ? "helper module missing" : message}`);
  }

  if (helper) {
    const { buildMaintenanceBreakdownLinkedTotals } = helper;
    check("Item 1 helper", "breakdown bd-alpha", () => {
      const total = buildMaintenanceBreakdownLinkedTotals(rows).get("breakdown:bd-alpha");
      assert.ok(total, "expected a linked total for breakdown bd-alpha");
      assert.equal(total.totalLinkedCost, 550);
      assert.equal(total.linkedPurchaseCount, 2);
    });
    check("Item 1 helper", "maintenance request mr-pump", () => {
      const total = buildMaintenanceBreakdownLinkedTotals(rows).get("maintenance:mr-pump");
      assert.ok(total, "expected a linked total for maintenance request mr-pump");
      assert.equal(total.totalLinkedCost, 75);
      assert.equal(total.linkedPurchaseCount, 1);
    });
  }

  check("Item 1 helper", "cost-tracking summary calls the helper", () => {
    const route = readFileSync(new URL("../src/app/api/cost-tracking/summary/route.ts", import.meta.url), "utf8");
    assert.match(route, /\bbuildMaintenanceBreakdownLinkedTotals\s*\(/, "missing helper call");
  });

  console.log("\nFailures by section");
  for (const [section, count] of Object.entries(failures)) {
    console.log(`${section}: ${count}`);
  }
  if (Object.values(failures).some((count) => count > 0)) process.exitCode = 1;
}

void main();
