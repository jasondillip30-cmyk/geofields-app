// F-NK2 prod port: project-locked /rigs must not paint $0 when money is hidden or missing.
// Field/Staff/Mechanic get no money rows. A missing map entry is Hidden, never 0.
// Pure (no database).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { canAccess } from "../src/lib/auth/permissions";
import { formatCurrency } from "../src/lib/utils";
import { rigProfileMoneyRows } from "../src/app/rigs/rig-money";

const page = readFileSync("src/app/rigs/page.tsx", "utf8");
assert.match(page, /title="Rig profiles"/);
assert.match(page, /rigProfileMoneyRows\(/, "locked rig cards use rigProfileMoneyRows");
assert.doesNotMatch(
  page,
  /const revenue = rigRevenueMap\.get\(rig\.id\) \|\| 0;\s*const expenses = rigExpenseMap\.get\(rig\.id\) \|\| 0;\s*const profitability = revenue - expenses/,
  "locked profile money must not default missing amounts to 0"
);
assert.doesNotMatch(page, /\["Revenue", formatCurrency\(revenue\)\]/, "Revenue is not formatted from a defaulted zero");
assert.doesNotMatch(page, /\["Profitability", formatCurrency\(profitability\)\]/, "Profitability is not formatted from a defaulted zero");

for (const role of ["FIELD", "STAFF", "MECHANIC"] as const) {
  assert.equal(canAccess(role, "finance:view"), false, `${role} has no finance:view`);
  const rows = rigProfileMoneyRows({ canEverSeeMoney: false, revenue: 0, expenses: 0 });
  assert.deepEqual(rows, [], `${role}: money rows omitted even if a 0 sneaks in`);
  assert.doesNotMatch(rows.flat().join(" "), /\$/, `${role}: no dollar amount`);
}

const hidden = rigProfileMoneyRows({ canEverSeeMoney: true, revenue: undefined, expenses: undefined });
assert.deepEqual(hidden, [
  ["Revenue", "Hidden"],
  ["Expenses", "Hidden"],
  ["Profitability", "Hidden"],
]);
assert.doesNotMatch(hidden.flat().join(" "), /\$0|\b0\b/, "missing amounts are Hidden, never 0");

const visible = rigProfileMoneyRows({ canEverSeeMoney: true, revenue: 250124, expenses: 34000 });
assert.deepEqual(visible, [
  ["Revenue", formatCurrency(250124)],
  ["Expenses", formatCurrency(34000)],
  ["Profitability", formatCurrency(216124)],
]);
assert.doesNotMatch(visible.flat().join(" "), /Hidden/);

const realZero = rigProfileMoneyRows({ canEverSeeMoney: true, revenue: 0, expenses: 0 });
assert.deepEqual(realZero, [
  ["Revenue", formatCurrency(0)],
  ["Expenses", formatCurrency(0)],
  ["Profitability", formatCurrency(0)],
]);

const mixed = rigProfileMoneyRows({ canEverSeeMoney: true, revenue: 1000, expenses: undefined });
assert.deepEqual(mixed, [
  ["Revenue", formatCurrency(1000)],
  ["Expenses", "Hidden"],
  ["Profitability", "Hidden"],
]);

console.log("rigs hidden money checks passed.");
