// F-NK2 / F-HR1: project-locked /rigs must not paint $0 when money is hidden.
// Field/Staff/Mechanic get no money rows.
// When the profit summary call succeeds but a rig is absent, money-seeing roles see $0.
// Hidden is only for a failed or blocked call.
// Pure (no database).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { canAccess } from "../src/lib/auth/permissions";
import { formatCurrency } from "../src/lib/utils";
import { rigProfileMoneyRows } from "../src/app/rigs/rig-money";

const page = readFileSync("src/app/rigs/page.tsx", "utf8");
assert.match(page, /title="Rig profiles"/);
assert.match(page, /rigProfileMoneyRows\(/, "locked rig cards use rigProfileMoneyRows");
assert.match(
  page,
  /profitSummaryOk/,
  "locked cards must pass whether the profit summary call succeeded"
);
assert.doesNotMatch(
  page,
  /const revenue = rigRevenueMap\.get\(rig\.id\) \|\| 0;\s*const expenses = rigExpenseMap\.get\(rig\.id\) \|\| 0;\s*const profitability = revenue - expenses/,
  "locked profile money must not default missing amounts to 0"
);
assert.doesNotMatch(page, /\["Revenue", formatCurrency\(revenue\)\]/, "Revenue is not formatted from a defaulted zero");
assert.doesNotMatch(page, /\["Profitability", formatCurrency\(profitability\)\]/, "Profitability is not formatted from a defaulted zero");

for (const role of ["FIELD", "STAFF", "MECHANIC"] as const) {
  assert.equal(canAccess(role, "finance:view"), false, `${role} has no finance:view`);
  const rows = rigProfileMoneyRows({
    canEverSeeMoney: false,
    profitSummaryOk: true,
    revenue: 0,
    expenses: 0
  });
  assert.deepEqual(rows, [], `${role}: money rows omitted even if a 0 sneaks in`);
  assert.doesNotMatch(rows.flat().join(" "), /\$/, `${role}: no dollar amount`);
}

const blocked = rigProfileMoneyRows({
  canEverSeeMoney: true,
  profitSummaryOk: false,
  revenue: undefined,
  expenses: undefined
});
assert.deepEqual(blocked, [
  ["Revenue", "Hidden"],
  ["Expenses", "Hidden"],
  ["Profitability", "Hidden"],
]);
assert.doesNotMatch(blocked.flat().join(" "), /\$0|\b0\b/, "a failed or blocked call is Hidden, never 0");

// F-HR1: a successful summary that simply omits an idle rig is a real zero.
const absentOnSuccess = rigProfileMoneyRows({
  canEverSeeMoney: true,
  profitSummaryOk: true,
  revenue: undefined,
  expenses: undefined
});
assert.deepEqual(absentOnSuccess, [
  ["Revenue", formatCurrency(0)],
  ["Expenses", formatCurrency(0)],
  ["Profitability", formatCurrency(0)],
]);
assert.doesNotMatch(absentOnSuccess.flat().join(" "), /Hidden/, "absent rig after a successful call is not Hidden");

const visible = rigProfileMoneyRows({
  canEverSeeMoney: true,
  profitSummaryOk: true,
  revenue: 250124,
  expenses: 34000
});
assert.deepEqual(visible, [
  ["Revenue", formatCurrency(250124)],
  ["Expenses", formatCurrency(34000)],
  ["Profitability", formatCurrency(216124)],
]);
assert.doesNotMatch(visible.flat().join(" "), /Hidden/);

const realZero = rigProfileMoneyRows({
  canEverSeeMoney: true,
  profitSummaryOk: true,
  revenue: 0,
  expenses: 0
});
assert.deepEqual(realZero, [
  ["Revenue", formatCurrency(0)],
  ["Expenses", formatCurrency(0)],
  ["Profitability", formatCurrency(0)],
]);

const mixedAbsentExpense = rigProfileMoneyRows({
  canEverSeeMoney: true,
  profitSummaryOk: true,
  revenue: 1000,
  expenses: undefined
});
assert.deepEqual(mixedAbsentExpense, [
  ["Revenue", formatCurrency(1000)],
  ["Expenses", formatCurrency(0)],
  ["Profitability", formatCurrency(1000)],
]);

const mixedBlockedExpense = rigProfileMoneyRows({
  canEverSeeMoney: true,
  profitSummaryOk: false,
  revenue: 1000,
  expenses: undefined
});
assert.deepEqual(mixedBlockedExpense, [
  ["Revenue", formatCurrency(1000)],
  ["Expenses", "Hidden"],
  ["Profitability", "Hidden"],
]);

console.log("rigs hidden money checks passed.");
