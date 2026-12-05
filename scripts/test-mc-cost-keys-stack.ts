// The cost toggle (CT commits) and rate history / live pricing / billing feed meet on wave2/stack: every money field either side introduced is a COST_KEY, and the
// non-money fields next to them (dates, codes, units, currency labels, review flags, hours) are NOT hidden. Pure, no database.
import assert from "node:assert/strict";

import { HIDDEN_COST, isCostKey, redactCostFields } from "../src/lib/cost-visibility";

// rate history + billing feed + live pricing money
for (const key of ["unitRate", "originalAmount", "fxRate", "billableAmount", "billable_amount", "billableBasis", "calculatedBillableAmount", "contractRatePerM", "contractDayRate", "contractLumpSumValue", "revenue", "totalBillable"]) {
  assert.ok(isCostKey(key), `${key} is a cost key (rate history / billing)`);
}
// cost toggle (F-CT7 / F-CT8) money
for (const key of ["estimatedTotalCost", "estimatedUnitCost", "approvedTotalCost", "actualPostedCost", "estimatedAmount", "lineTotal", "line_total"]) {
  assert.ok(isCostKey(key), `${key} is a cost key (cost toggle)`);
}
// not money: must stay visible
for (const key of ["effectiveFrom", "effectiveTo", "itemCode", "unit", "originalCurrency", "fxRateDate", "fxSource", "isActive", "quantity", "setupHours", "standbyHours", "workHours", "rigMoves", "unpriced", "billingReview", "noRate", "unitMismatch", "held", "beforeProjectStart", "totalMetersDrilled", "totalCount"]) {
  assert.ok(!isCostKey(key), `${key} is not money and stays visible`);
}

const rateLine = { itemCode: "SETUP_HOURS", unit: "hour", unitRate: 50, originalAmount: 125000, originalCurrency: "TZS", fxRate: 2500, fxRateDate: "2026-03-01", fxSource: "BOT", effectiveFrom: "2026-04-01", effectiveTo: null, isActive: true };
assert.deepEqual(redactCostFields({ data: [rateLine] }, false), {
  data: [{ ...rateLine, unitRate: HIDDEN_COST, originalAmount: HIDDEN_COST, fxRate: HIDDEN_COST }]
}, "a rate-history line: the three money fields are hidden, dates and labels stay");
const report = { id: "r1", date: "2026-04-01", setupHours: 2, standbyHours: 3, billableAmount: 228, billingReview: { noRate: ["STANDBY_HOURS"], unitMismatch: [], held: [] }, unpriced: { noRate: ["STANDBY_HOURS"], unitMismatch: [], held: [] }, billableLines: [{ itemCode: "SETUP_HOURS", unit: "hour", quantity: 2 }] };
assert.deepEqual(redactCostFields(report, false), { ...report, billableAmount: HIDDEN_COST }, "a drill report: only the amount is hidden; hours, lines and the REVIEW flags stay");
assert.deepEqual(redactCostFields(report, true), report, "costs ON: untouched");
console.log("cost keys on the stack passed: rate history + billing + cost toggle money is hidden, hours/dates/flags are not");
