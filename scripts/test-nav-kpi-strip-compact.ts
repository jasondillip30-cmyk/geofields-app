import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { projectStripItems } from "../src/app/projects/projects-money-view";
import { reportMoneyText, reportTotalsItems } from "../src/app/reports/report-money";
import { dashboardFinancialKpiValues } from "../src/components/dashboard/company-dashboard-helpers";
import { emptySummary } from "../src/components/dashboard/company-dashboard-types";
import { overviewMoneyStripItems } from "../src/components/dashboard/overview-strips";
import { StatStrip } from "../src/components/ui/stat-strip";
import { formatCurrency, formatStripCurrency } from "../src/lib/utils";

(globalThis as { React?: typeof React }).React = React;

const large = 37_363_495;
const billions = 93_408_737_500;
const smaller = 747_270;
const exact = formatCurrency(large);

const projectOptions = {
  moneyVisible: true,
  density: "detailed" as const,
  isScoped: false,
  totals: { revenue: large, cost: billions, profit: -large, meters: large, margin: -12 },
  unassignedCost: smaller,
  projectCount: 3,
  activeProjectCount: 2,
  assignedRigCount: 1,
};
const projectItems = projectStripItems(projectOptions);
const projectsMarkup = renderToStaticMarkup(React.createElement(StatStrip, { items: projectItems, phoneCols: 3 }));
const valueNodes = [...projectsMarkup.matchAll(/<span\b([^>]*\sdata-stat-value="[^"]*"[^>]*)>([^<]*)<\/span>/g)];
assert.deepEqual(valueNodes.map(([, , value]) => value), ["3", "1", "$37.4M", "$93.4B", "-$37.4M", "37,363,495", "$747,270"]);
const moneyNodes = [valueNodes[2], valueNodes[3], valueNodes[4], valueNodes[6]];
for (const [index, amount] of [large, billions, -large, smaller].entries()) {
  const [, attributes] = moneyNodes[index];
  const fullValue = formatCurrency(amount);
  assert.ok(attributes.includes(` title="${fullValue}"`));
  assert.ok(attributes.includes(` aria-label="${fullValue}"`));
}
for (const [, attributes] of [valueNodes[0], valueNodes[1], valueNodes[5]]) {
  assert.doesNotMatch(attributes, /\s(?:title|aria-label)=/);
}
const fieldItems = projectStripItems({ ...projectOptions, moneyVisible: false });
assert.deepEqual(fieldItems.map(({ value }) => value), ["3", "1", "37,363,495"]);
assert.ok(fieldItems.every(({ fullValue, chip }) => fullValue === undefined && chip === undefined));

const millions = formatStripCurrency(large);
assert.match(millions.value, /^\$37\.4M$/);
assert.equal(millions.fullValue, exact);
assert.deepEqual(formatStripCurrency(billions), { value: "$93.4B", fullValue: "$93,408,737,500" });
assert.deepEqual(formatStripCurrency(smaller), { value: formatCurrency(smaller), fullValue: formatCurrency(smaller) });
assert.match(formatStripCurrency(-large).value, /^-\$.*M$/);

const snapshot = { ...emptySummary.snapshot, totalRevenue: large, totalExpenses: billions, grossProfit: -large, totalMeters: large };
const overview = { snapshot, hasScopeFilters: true, isFilteredEmpty: false, buildHref: (path: string) => path };
const visibleKpis = dashboardFinancialKpiValues(true, { snapshot });
const readValues = (items: ReturnType<typeof overviewMoneyStripItems>) => items.map(({ value, fullValue }) => [value, fullValue]);
assert.deepEqual(readValues(overviewMoneyStripItems({ ...overview, financialKpis: visibleKpis })), [
  ["37,363,495", undefined], ["$37.4M", exact], ["$93.4B", formatCurrency(billions)], ["-$37.4M", formatCurrency(-large)],
]);
const hiddenKpis = dashboardFinancialKpiValues(false, { snapshot });
const hiddenOverview = overviewMoneyStripItems({ ...overview, financialKpis: hiddenKpis }).slice(1);
assert.deepEqual(readValues(hiddenOverview), Array(3).fill(["Hidden", undefined]));
assert.ok(hiddenOverview.every(({ chip }) => chip === undefined));
const emptyOverview = overviewMoneyStripItems({ ...overview, isFilteredEmpty: true, financialKpis: visibleKpis });
assert.deepEqual(readValues(emptyOverview), Array(4).fill(["—", undefined]));

const reportTotals = { totalRevenue: large, totalExpenses: "hidden", grossProfit: -large, profitMarginPercent: "hidden" };
const reportItems = reportTotalsItems(reportTotals, true);
assert.deepEqual(readValues(reportItems), [["$37.4M", exact], ["Hidden", undefined], ["-$37.4M", formatCurrency(-large)], ["Hidden", undefined]]);
assert.ok(reportItems.every(({ chip }) => chip === undefined));
assert.deepEqual(readValues(reportTotalsItems(reportTotals, false)), Array(4).fill(["-", undefined]));
assert.equal(reportMoneyText(large), exact);

console.log("StatStrip compact money checks passed for Projects, Overview, and Reports.");
