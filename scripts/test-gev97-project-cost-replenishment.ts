import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  classifyApprovedSpendRows,
  type ApprovedExpenseRowInput,
  type ApprovedMovementRowInput,
  type ApprovedRequisitionContextRowInput
} from "../src/lib/approved-spend-classification";
import { buildProjectRigCostTotals } from "../src/lib/cost-tracking-project-rig-totals";
import { buildProjectExpensePolicySummary } from "../src/lib/project-expense-policy";

const projectId = "project-1";
const rigId = "rig-2";
const maintenanceRequestId = "mr-1";
const unassigned = { projectId: null, rigId: null };

const expense = (id: string, amount: number): ApprovedExpenseRowInput => ({
  id,
  amount,
  date: "2026-11-30T00:00:00.000Z",
  category: "Spare Parts",
  subcategory: null,
  entrySource: "INVENTORY",
  notes: null,
  projectId,
  rigId
});

const movement = (
  expenseId: string,
  movementType: "IN" | "OUT"
): ApprovedMovementRowInput => ({
  id: `${expenseId}-${movementType}`,
  expenseId,
  movementType,
  projectId,
  rigId,
  maintenanceRequestId,
  breakdownReportId: null
});

const stockUp = (expenseId: string): ApprovedRequisitionContextRowInput => ({
  expenseId,
  requisitionCode: `REQ-${expenseId}`,
  type: "INVENTORY_STOCK_UP",
  liveProjectSpendType: null,
  projectId,
  rigId,
  maintenanceRequestId,
  breakdownReportId: null
});

const rows = classifyApprovedSpendRows({
  expenses: [
    expense("stock-in", 1000),
    expense("mixed", 600),
    expense("stock-out", 150),
    { ...expense("operating", 200), category: "Fuel", entrySource: "MANUAL" },
    { ...expense("unassigned-stock-in", 400), ...unassigned }
  ],
  movements: [
    movement("stock-in", "IN"),
    movement("mixed", "IN"),
    movement("mixed", "OUT"),
    movement("stock-out", "OUT"),
    { ...movement("unassigned-stock-in", "IN"), ...unassigned, maintenanceRequestId: null }
  ],
  maintenanceContexts: [{ id: maintenanceRequestId, breakdownReportId: null }],
  usageContexts: [],
  requisitionContexts: [stockUp("mixed")],
  receiptContexts: []
});

const rowsByExpense = new Map(rows.map((row) => [row.expenseId, row]));
const stockIn = rowsByExpense.get("stock-in");
assert.equal(stockIn?.purposeBucket, "STOCK_REPLENISHMENT");
assert.equal(stockIn.maintenanceRequestId, maintenanceRequestId);
const stockInTotals = buildProjectRigCostTotals([stockIn]);
const stockInProject = stockInTotals.projects.get(projectId);
const stockInRig = stockInTotals.rigs.get(rigId);
assert.equal(stockInProject?.totalRecognizedCost, 0, "Pure stock-IN is excluded from project cost");
assert.equal(stockInProject.inventoryPurchaseCost, 1000);
assert.equal(stockInRig?.totalRecognizedCost, 0, "Pure stock-IN is excluded from rig cost");
assert.equal(stockInRig.inventoryPartsCost, 1000);

const mixed = rowsByExpense.get("mixed");
assert.equal(mixed?.purposeBucket, "MAINTENANCE_COST");
const mixedTotals = buildProjectRigCostTotals([mixed]);
const mixedProject = mixedTotals.projects.get(projectId);
const mixedRig = mixedTotals.rigs.get(rigId);
assert.equal(mixedProject?.totalRecognizedCost, 600);
assert.equal(mixedProject.maintenanceLinkedCost, 600);
assert.equal(mixedProject.inventoryPurchaseCost, 0);
assert.equal(mixedRig?.totalRecognizedCost, 600);
assert.equal(mixedRig.maintenanceCost, 600);
assert.equal(mixedRig.inventoryPartsCost, 0);

assert.equal(rowsByExpense.get("stock-out")?.purposeBucket, "MAINTENANCE_COST");
assert.equal(rowsByExpense.get("operating")?.purposeBucket, "OPERATING_COST");
const combinedRows = rows.filter((row) => row.expenseId !== "unassigned-stock-in");
const combinedTotals = buildProjectRigCostTotals(combinedRows);
const combinedProject = combinedTotals.projects.get(projectId);
assert.equal(combinedProject?.totalRecognizedCost, 950);
assert.equal(combinedProject.inventoryPurchaseCost, 1000);

const policyTotal = buildProjectExpensePolicySummary(combinedRows).total;
const spendExcludingReplenishment = combinedRows
  .filter((row) => row.purposeBucket !== "STOCK_REPLENISHMENT")
  .reduce((total, row) => total + row.amount, 0);
const projectTotal = Array.from(combinedTotals.projects.values())
  .reduce((total, project) => total + project.totalRecognizedCost, 0);
assert.equal(spendExcludingReplenishment, policyTotal);
assert.equal(projectTotal, policyTotal, "Project totals should match the /reports project expense policy");

const unassignedStockIn = rowsByExpense.get("unassigned-stock-in");
assert.equal(unassignedStockIn?.purposeBucket, "STOCK_REPLENISHMENT");
const unassignedTotals = buildProjectRigCostTotals([unassignedStockIn]);
const unassignedProject = unassignedTotals.projects.get("__unassigned_project__");
const unassignedRig = unassignedTotals.rigs.get("__unassigned_rig__");
assert.equal(unassignedProject?.totalRecognizedCost, 0);
assert.equal(unassignedProject.inventoryPurchaseCost, 400);
assert.equal(unassignedRig?.totalRecognizedCost, 0);
assert.equal(unassignedRig.inventoryPartsCost, 400);

const route = readFileSync(new URL("../src/app/api/cost-tracking/summary/route.ts", import.meta.url), "utf8");
assert.match(
  route,
  /\bbuildCostByProjectAndRig\s*\(\s*classifiedRows\s*,\s*names\s*\)/,
  "The route should use the shared project and rig cost helper"
);
assert.match(
  route,
  /\bconst\s+totalRecognizedSpend\s*=\s*purposeTotals\.recognizedSpendTotal\s*;/,
  "Company-wide recognized spend should include all approved spend"
);
assert.match(
  route,
  /\btrendEntry\.totalRecognizedCost\s*\+=\s*row\.amount\s*;/,
  "The cost trend should still add each approved row's amount"
);

console.log("PASS GEV-97 project and rig totals exclude stock replenishment and count issued stock.");
