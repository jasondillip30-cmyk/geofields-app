import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { StatStrip, type StatStripItem } from "../src/components/ui/stat-strip";
import { DataTable } from "../src/components/ui/table";

(globalThis as { React?: typeof React }).React = React;

async function main() {
  const { isReportMoneyNumber, reportMoneyText, reportMarginText, reportTotalsItems, reportProfitabilityRow } = await import("../src/app/reports/report-money");
  const hiddenTotals = {
    totalRevenue: "hidden",
    totalExpenses: "hidden",
    grossProfit: "hidden",
    profitMarginPercent: "hidden",
  };
  const renderStrip = (items: StatStripItem[]) => renderToStaticMarkup(React.createElement(StatStrip, { items }));
  const hiddenItems = reportTotalsItems(hiddenTotals, true);
  assert.deepEqual(hiddenItems.map(({ label }) => label), ["Revenue", "Expenses", "Gross profit", "Profit margin"]);
  assert.deepEqual(hiddenItems.map(({ value }) => value), ["Hidden", "Hidden", "Hidden", "Hidden"]);
  assert.ok(hiddenItems.every(({ tone }) => tone === undefined || tone === "neutral"));
  const hiddenStrip = renderStrip(hiddenItems);
  assert.equal([...hiddenStrip.matchAll(/>Hidden<\/span>/g)].length, 4);
  assert.doesNotMatch(hiddenStrip, /\$0|gf-strip-value-danger/);
  assert.deepEqual(reportTotalsItems(hiddenTotals, false).map(({ value }) => value), ["-", "-", "-", "-"]);

  const invalidAmounts = ["hidden", "0", "51.7", "unavailable", null, undefined, NaN, Infinity, -Infinity];
  for (const amount of invalidAmounts) {
    assert.equal(isReportMoneyNumber(amount), false);
    assert.equal(reportMoneyText(amount), "Hidden");
    assert.equal(reportMarginText(amount), "Hidden");
  }
  assert.equal(reportMarginText({ toFixed: () => assert.fail("should not call toFixed on a non-number") }), "Hidden");
  assert.equal(isReportMoneyNumber(0), true);
  assert.equal(reportMoneyText(0), "$0");
  assert.equal(reportMarginText(0), "0.0%");

  const mixedItems = reportTotalsItems({ ...hiddenTotals, totalRevenue: 747270, grossProfit: -200, profitMarginPercent: 51.7 }, true);
  assert.deepEqual(mixedItems.map(({ value }) => value), ["$747,270", "Hidden", "-$200", "51.7%"]);
  assert.equal(mixedItems[2].tone, "danger");
  assert.equal(reportTotalsItems({ ...hiddenTotals, grossProfit: 10 }, true)[2].tone, "good");

  const hiddenRow = reportProfitabilityRow({ name: "Project A", revenue: "hidden", expenses: null, profit: NaN, marginPercent: "hidden" });
  assert.deepEqual(hiddenRow, ["Project A", "Hidden", "Hidden", "Hidden", "Hidden"]);
  const table = renderToStaticMarkup(React.createElement(DataTable, {
    columns: ["Project", "Revenue", "Expenses", "Profit", "Margin"],
    rows: [hiddenRow],
  }));
  assert.equal([...table.matchAll(/>Hidden<\/td>/g)].length, 4);
  assert.doesNotMatch(table, /\$0/);

  const page = readFileSync("src/app/reports/page.tsx", "utf8");
  assert.doesNotMatch(page, /\.toFixed\s*\(|\bformatCurrency\b/);
  assert.match(page, /items=\{reportTotalsItems\(summary\.totals, showTotals\)\}/);
  assert.match(page, /reportMoneyText\(entry\.revenue\)/);
  assert.match(page, /reportMoneyText\(entry\.amount\)/);
  for (const breakdown of ["projectProfitability", "rigProfitability"]) {
    assert.ok(page.includes(`summary.reports.${breakdown}.map(reportProfitabilityRow)`));
  }
  for (const [period, fields] of [["daily", ["revenue", "expenses"]], ["weekly", ["revenue", "expenses", "profit"]], ["monthly", ["revenue", "expenses", "profit"]]] as const) {
    for (const field of fields) assert.ok(page.includes(`reportMoneyText(summary.summaries.${period}.${field})`));
  }
  assert.match(page, /const chartRows = rows\.filter\(.*isReportMoneyNumber\(row\.amount\)\);/);
  assert.match(page, /<RankedAmountBars rows=\{chartRows\}/);

  console.log("Reports hidden money checks passed.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
