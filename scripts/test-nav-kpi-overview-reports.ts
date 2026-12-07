import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { dashboardFinancialKpiValues } from "../src/components/dashboard/company-dashboard-helpers";
import { emptySummary } from "../src/components/dashboard/company-dashboard-types";
import { StatStrip, type StatStripItem } from "../src/components/ui/stat-strip";

// Standalone tsx uses the classic JSX runtime for the shared UI components.
(globalThis as { React?: typeof React }).React = React;

async function main() {
  const overview = readFileSync("src/components/dashboard/company-dashboard-content.tsx", "utf8");
  const reports = readFileSync("src/app/reports/page.tsx", "utf8");
  for (const [screen, source] of [["Overview", overview], ["Reports", reports]]) {
    assert.match(source, /import\s+\{\s*StatStrip\s*\}\s+from\s+"@\/components\/ui\/stat-strip";/, `${screen} imports StatStrip`);
  }

  assert.match(overview, /<StatStrip\s+ariaLabel="Money"\s+phoneCols=\{3\}\s+items=\{overviewMoneyStripItems\(/);
  assert.match(overview, /<StatStrip\s+ariaLabel="Operations"\s+size="sm"\s+phone="list"\s+items=\{overviewOperationsStripItems\(/);
  assert.match(overview, /<h2 className="sr-only">Drilling Profitability KPIs<\/h2>/);
  const overviewKpis = overview.slice(overview.indexOf('<h2 className="sr-only">Drilling Profitability KPIs'));
  assert.doesNotMatch(overviewKpis.split("{forecastingEnabled ? (")[0], /<(?:MetricCard|SectionHeader)\b/);
  assert.doesNotMatch(overview, /max-sm:hidden/);
  assert.match(overview, /<h2 className="sr-only">Operational Scope KPIs<\/h2>/);

  assert.match(reports, /<StatStrip\s+ariaLabel="Report totals"\s+phoneCols=\{2\}/);
  assert.doesNotMatch(reports, /\bMetricCard\b/);
  assert.match(reports, /const showTotals = !loading && !error;/);
  for (const [label, field] of [["Revenue", "totalRevenue"], ["Expenses", "totalExpenses"], ["Gross profit", "grossProfit"]]) {
    assert.ok(reports.includes(`label: "${label}",`));
    assert.ok(reports.includes(`value: showTotals ? formatCurrency(summary.totals.${field}) : "-"`));
  }
  assert.match(reports, /label: "Profit margin",\s+value: !showTotals \|\| summary\.totals\.profitMarginPercent === null \? "-" :/);
  assert.match(reports, /tone: summary\.totals\.grossProfit >= 0 \? "good" : "danger"/);

  const { overviewMoneyStripItems, overviewOperationsStripItems } = await import("../src/components/dashboard/overview-strips");
  const snapshot = {
    ...emptySummary.snapshot,
    totalMeters: 120,
    totalRevenue: 200,
    totalExpenses: 101,
    grossProfit: 99,
    totalClients: 2,
    totalProjects: 3,
    totalRigs: 6,
    activeRigs: 3,
    idleRigs: 1,
    maintenanceRigs: 1,
    pendingApprovals: 2,
    approvedToday: 1
  };
  const scope = {
    hasScopeFilters: true,
    isFilteredEmpty: false,
    buildHref: (path: string, overrides?: Record<string, string | null | undefined>) => {
      const query = new URLSearchParams({ clientId: "test-client" });
      for (const [key, value] of Object.entries(overrides ?? {})) {
        if (value) query.set(key, value);
      }
      return `${path}?${query}`;
    }
  };
  const payload = { snapshot };
  const renderMoney = (items: StatStripItem[]) =>
    renderToStaticMarkup(React.createElement(StatStrip, { ariaLabel: "Money", phoneCols: 3, items }));
  const renderedValues = (markup: string) =>
    Array.from(markup.matchAll(/\sdata-stat-value(?:="[^"]*")?[^>]*>([^<]+)<\/span>/g), ([, value]) => value);

  const hiddenKpis = [
    dashboardFinancialKpiValues(false, payload),
    dashboardFinancialKpiValues(true, { ...payload, costsHidden: true })
  ];
  for (const financialKpis of hiddenKpis) {
    for (const isFilteredEmpty of [false, true]) {
      const items = overviewMoneyStripItems({ ...scope, isFilteredEmpty, snapshot, financialKpis });
      const markup = renderMoney(items);
      assert.deepEqual(renderedValues(markup), [isFilteredEmpty ? "—" : "120", "Hidden", "Hidden", "Hidden"]);
      assert.ok(items.slice(1).every(({ href, chip }) => href === undefined && chip === undefined));
      assert.equal([...markup.matchAll(/href="/g)].length, 1, "only Metres drilled remains linked");
      assert.doesNotMatch(markup, /\$0|gf-strip-chip|% margin/);
    }
  }

  const financialKpis = dashboardFinancialKpiValues(true, payload);
  const visible = overviewMoneyStripItems({ ...scope, snapshot, financialKpis });
  assert.deepEqual(visible.map(({ label }) => label), ["Metres drilled", "Revenue (Scope)", "Expenses (Scope)", "Profit (Scope)"]);
  assert.deepEqual(visible.map(({ href }) => href), [
    "/drilling-reports?clientId=test-client", "/spending?clientId=test-client",
    "/spending?clientId=test-client", "/spending/profit?clientId=test-client"
  ]);
  assert.deepEqual(visible.filter(({ hero }) => hero).map(({ label, chip }) => [label, chip]), [["Profit (Scope)", "49.5% margin"]]);
  assert.match(renderMoney(visible), /gf-strip-hero[^>]*>[\s\S]*gf-strip-chip">49\.5% margin/);
  const negative = dashboardFinancialKpiValues(true, { snapshot: { ...snapshot, grossProfit: -1 } });
  assert.equal(overviewMoneyStripItems({ ...scope, snapshot, financialKpis: negative })[3].tone, "danger");

  const empty = overviewMoneyStripItems({ ...scope, snapshot, financialKpis, isFilteredEmpty: true });
  assert.deepEqual(renderedValues(renderMoney(empty)), ["—", "—", "—", "—"]);
  assert.ok(empty.every(({ note, chip }) => note === "No data for current filters" && chip === undefined));
  assert.doesNotMatch(renderMoney(empty), /gf-strip-chip/);

  const operations = overviewOperationsStripItems({ ...scope, snapshot, breakdownRigCount: 1 });
  assert.deepEqual(operations.map(({ label }) => label), [
    "Clients (Scope)", "Projects (Scope)", "Rigs (Scope)", "Active rigs",
    "In maintenance", "Breakdowns", "Pending approvals", "Approved today"
  ]);
  assert.deepEqual(operations.map(({ value }) => value), ["2", "3", "6", "3", "1", "1", "2", "1"]);
  assert.deepEqual(operations.map(({ href }) => href), [
    "/clients?clientId=test-client", "/projects?clientId=test-client", "/rigs?clientId=test-client",
    "/rigs?clientId=test-client&status=ACTIVE", "/rigs?clientId=test-client&status=MAINTENANCE",
    "/rigs?clientId=test-client&status=BREAKDOWN", "/approvals?clientId=test-client&workspace=workshop",
    "/approvals?clientId=test-client&workspace=workshop"
  ]);
  assert.equal(operations[3].note, "1 idle");
  assert.equal(operations[5].note, "needs a fix");
  assert.equal(operations[5].noteTone, "danger");
  assert.equal(operations[5].tone, undefined);
  const emptyOperations = overviewOperationsStripItems({ ...scope, snapshot, breakdownRigCount: 0, isFilteredEmpty: true });
  assert.ok(emptyOperations.every(({ value, note }) => value === "—" && note === "No data for current filters"));
  assert.equal(emptyOperations[5].noteTone, undefined);

  console.log("Overview and Reports StatStrip checks passed.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
