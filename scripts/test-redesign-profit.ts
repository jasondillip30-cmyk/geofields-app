// Redesign A, Profit page, reworked to the approved mockups (geofields-team/redesign/round1/after/profit-simple-desktop.png,
// profit-detailed-desktop.png, profit-phone.png). No database: the helpers are pure and the layout is checked from source.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { budgetHealth, categoryRows, largestExpenseLines, marginPercent, profitSeries, revenuePerMetre } from "../src/lib/profit-view";

const rows = categoryRows([
  { category: "Fuel", totalCost: 200, percentOfTotalExpenses: 20 },
  { category: "Labour", totalCost: 700, percentOfTotalExpenses: 70 },
  { category: "Unused", totalCost: 0, percentOfTotalExpenses: 0 },
  { category: "Bits", totalCost: 100, percentOfTotalExpenses: Number.NaN }
]);
assert.deepEqual(rows.map((r) => r.category), ["Labour", "Fuel", "Bits"], "biggest first, zero-cost dropped");
assert.equal(rows[2].share, 10, "share computed when the payload percent is missing");
assert.deepEqual(categoryRows([]), []);

// margin: profit / revenue, null without revenue (never a made-up 0%)
assert.equal(marginPercent({ totalRevenue: 250124, totalProfit: 216124 })?.toFixed(1), "86.4");
assert.equal(marginPercent({ totalRevenue: 0, totalProfit: -5 }), null);

// "Profit by month" (Month) and by week (Week): buckets from the API trend, with the running total the line draws.
const daily = [
  { bucketStart: "2026-11-02", label: "", revenue: 100, expenses: 40, profit: 60 },
  { bucketStart: "2026-11-03", label: "", revenue: 50, expenses: 10, profit: 40 },
  { bucketStart: "2026-11-12", label: "", revenue: 20, expenses: 30, profit: -10 },
  { bucketStart: "2026-12-01", label: "", revenue: 80, expenses: 20, profit: 60 }
];
const byMonth = profitSeries(daily, "day", "month");
assert.deepEqual(byMonth.map((p) => [p.label, p.revenue, p.expenses, p.profit, p.cumulative]), [["Nov", 170, 80, 90, 90], ["Dec", 80, 20, 60, 150]]);
const byWeek = profitSeries(daily, "day", "week");
assert.deepEqual(byWeek.map((p) => [p.label, p.profit, p.cumulative]), [["2 Nov", 100, 100], ["9 Nov", -10, 90], ["30 Nov", 60, 150]], "weeks start on Monday");
const monthly = [{ bucketStart: "2026-10", label: "", revenue: 5, expenses: 1, profit: 4 }, { bucketStart: "2026-11", label: "", revenue: 6, expenses: 2, profit: 4 }];
assert.deepEqual(profitSeries(monthly, "month", "month").map((p) => [p.label, p.cumulative]), [["Oct", 4], ["Nov", 8]]);
assert.deepEqual(profitSeries(monthly, "month", "week"), [], "no weeks from month buckets");

// Largest expense lines: biggest four, this project's only, labelled "Category · Purpose" with a "28 Nov 2026" date.
const lines = largestExpenseLines(
  [
    { expenseId: "a", date: "2026-11-28T00:00:00.000Z", amount: 9600, accountingCategoryLabel: "Fuel", purposeLabel: "Diesel", linkedProjectId: "p1" },
    { expenseId: "b", date: "2026-11-21T00:00:00.000Z", amount: 7000, accountingCategoryLabel: "Transport", purposeLabel: "Rig move", linkedProjectId: "p1" },
    { expenseId: "c", date: "2026-11-20T00:00:00.000Z", amount: 99999, accountingCategoryLabel: "Fuel", purposeLabel: "Other job", linkedProjectId: "p2" },
    { expenseId: "d", date: "2026-11-14T00:00:00.000Z", amount: 7440, accountingCategoryLabel: "Fuel", purposeLabel: "Fuel", linkedProjectId: "p1" },
    { expenseId: "e", date: "2026-11-06T00:00:00.000Z", amount: 5000, accountingCategoryLabel: "Transport", purposeLabel: null, linkedProjectId: "p1" },
    { expenseId: "f", date: "2026-11-01T00:00:00.000Z", amount: 10, accountingCategoryLabel: "Misc", purposeLabel: "x", linkedProjectId: "p1" }
  ],
  "p1"
);
assert.deepEqual(lines.map((l) => [l.label, l.date, l.amount]), [["Fuel · Diesel", "28 Nov 2026", 9600], ["Fuel", "14 Nov 2026", 7440], ["Transport · Rig move", "21 Nov 2026", 7000], ["Transport", "6 Nov 2026", 5000]]);

// Budget health
assert.deepEqual(budgetHealth({ totalBudget: 160000, recognizedSpend: 34000 }), { budget: 160000, used: 34000, left: 126000, percent: 21.25, tone: "green" });
assert.equal(budgetHealth({ totalBudget: 100, recognizedSpend: 95 }).tone, "amber");
assert.equal(budgetHealth({ totalBudget: 100, recognizedSpend: 120 }).tone, "red");
assert.equal(budgetHealth({ totalBudget: 100, recognizedSpend: 120 }).percent, 100, "the bar never overflows");
assert.equal(budgetHealth({ totalBudget: 0, recognizedSpend: 50 }).budget, 0);
assert.equal(revenuePerMetre(250124, 312)?.toFixed(0), "802");
assert.equal(revenuePerMetre(100, 0), null);

// Layout (source)
const server = readFileSync("src/app/spending/profit/page.tsx", "utf8");
assert.match(server, /requirePagePermission\("finance:view"\)/, "server page guard (Sentinel S2)");
const page = readFileSync("src/app/spending/profit/profit-page-client.tsx", "utf8");
assert.doesNotMatch(page, /SpendingProfitFlowChart|Sankey|spending-profit-flow-chart/i, "no Sankey");
assert.match(page, /<ClearPageHeader/);
assert.match(page, /<AccessGate denyBehavior="redirect"\s+permission="finance:view"/);
assert.match(page, /\/api\/profit\/summary/);
const simpleAt = page.indexOf('data-testid="profit-simple"');
const detailedAt = page.indexOf('data-testid="profit-detailed"');
const phoneAt = page.indexOf('data-testid="profit-phone"');
assert.ok(simpleAt > 0 && detailedAt > 0 && phoneAt > 0);
assert.match(page, /density === "detailed" \?/, "Simple / Detailed on a laptop");
const kpis = page.slice(page.indexOf("function ProfitKpis"));
assert.ok(kpis.indexOf('"Revenue"') < kpis.indexOf('"Expenses"') && kpis.indexOf('"Expenses"') < kpis.indexOf('"Profit"'), "three cards: Revenue, Expenses, Profit");
assert.match(kpis, /bg-\[#1d1d1f\]/, "Profit is the dark card");
for (const title of ["Where the money went"]) assert.match(page.slice(simpleAt, detailedAt), new RegExp(title));
for (const title of ["Profit by month", "Expenses by category", "Revenue vs expenses", "Largest expense lines", "Budget health"]) assert.match(page.slice(detailedAt), new RegExp(title), `${title} in Detailed`);
assert.match(page.slice(phoneAt), /Where the money went/);
assert.match(page, /See all expenses/);
assert.match(page, /\/api\/budgets\/summary/, "budget health and the expense lines come from the finance-guarded budget summary");
// Style guide: a failed load says so in one plain sentence with the next action, never a row of $0 figures.
assert.match(page, /Profit could not be loaded just now\. Try again in a moment\./);
assert.match(page, /loadFailed/);
// The mockup wins over the guide: the phone "See all expenses" is the grey large button (profit-phone.png), not blue.
assert.match(page, /className="cl-btn grey lg"[^>]*\n?[^>]*data-testid="see-all-expenses"|<Link href=\{expensesHref\} className="cl-btn grey lg"/, "phone See all expenses stays grey");
console.log("redesign profit: ok");
