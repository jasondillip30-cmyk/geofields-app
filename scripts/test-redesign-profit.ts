// Redesign A slice 1 section 5: Profit page, Simple vs Detailed. No database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { categoryRows } from "../src/lib/profit-view";

const rows = categoryRows([
  { category: "Fuel", totalCost: 200, percentOfTotalExpenses: 20 },
  { category: "Labour", totalCost: 700, percentOfTotalExpenses: 70 },
  { category: "Unused", totalCost: 0, percentOfTotalExpenses: 0 },
  { category: "Bits", totalCost: 100, percentOfTotalExpenses: Number.NaN }
]);
assert.deepEqual(rows.map((r) => r.category), ["Labour", "Fuel", "Bits"], "biggest first, zero-cost dropped");
assert.equal(rows[2].share, 10, "share computed when the payload percent is missing");
assert.deepEqual(categoryRows([]), []);

const page = readFileSync("src/app/spending/profit/page.tsx", "utf8");
const simpleAt = page.indexOf('data-testid="profit-simple"');
const detailedAt = page.indexOf('title="Project profit view"');
assert.ok(simpleAt > 0 && detailedAt > 0);
assert.match(page, /density === "detailed" \? \(/, "the page switches on the Simple/Detailed preference");
const simple = page.slice(simpleAt);
assert.ok(simple.indexOf("profit-hero") < simple.indexOf("Revenue") && simple.indexOf("Revenue") < simple.indexOf("Expenses"), "Profit hero, then Revenue, then Expenses");
assert.match(simple, /data-testid="category-list"/, "category list in Simple");
assert.doesNotMatch(simple, /SpendingProfitFlowChart|LineTrendChart/, "no flow chart or trend chart in Simple");
assert.match(page.slice(detailedAt, simpleAt), /<SpendingProfitFlowChart/, "Detailed keeps the flow chart");
assert.equal((page.match(/data-testid="see-all-expenses"/g) ?? []).length, 2, "See all expenses is the one action in each layout");
// gating unchanged: finance:view page gate, same API, no new money route
assert.match(page, /<AccessGate denyBehavior="redirect"\s+permission="finance:view"/);
assert.match(page, /\/api\/profit\/summary/);
console.log("redesign profit: ok");
