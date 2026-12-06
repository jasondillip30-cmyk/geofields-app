// Sentinel N1 should-fix 1: /projects shows Revenue / Costs / Profit (metric cards, margin line, card-view profit, register columns) only to a
// viewer who may see money (finance:view AND the cost toggle = pageMoneyVisible). Field, Staff and Mechanic get NO money element at all (absent,
// never a $0 placeholder), even with the toggle ON; Office and Admin still get them. Server-rendered with react-dom/server. No database needed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { pageMoneyVisible } from "../src/lib/cost-visibility-pages";
import { DEFAULT_COST_VISIBILITY } from "../src/lib/cost-visibility";
// The app compiles JSX with Next's automatic runtime; tsx here uses the classic one, so the shared UI files need a global React.
(globalThis as { React?: typeof React }).React = React;
type MoneyView = typeof import("../src/app/projects/projects-money-view");

async function main() {
const { ProjectCardProfit, ProjectMoneyMetricCards, projectRegisterMoneyCells, projectRegisterMoneyColumns }: MoneyView = await import("../src/app/projects/projects-money-view");
const totals = { revenue: 0, cost: 0, profit: 0, meters: 120, margin: 0 }; // zeros: what a Field viewer would have got as placeholders
const row = { project: { id: "p1" }, revenue: 0, cost: 0, profit: 0 };
const MONEY = /Revenue|Costs?\b|Profit|margin|\$/;
const html = (node: React.ReactNode) => renderToStaticMarkup(React.createElement(React.Fragment, null, node));
const cellsText = (cells: React.ReactNode[]) => cells.map((c) => (typeof c === "string" ? c : html(c))).join(" | ");

for (const role of ["FIELD", "STAFF", "MECHANIC"] as const) {
  for (const costs of [DEFAULT_COST_VISIBILITY[role], true, false]) {
    const mv = pageMoneyVisible(role, costs);
    assert.equal(mv, false, `${role} costs=${costs}: no page money`);
    for (const density of ["detailed", "simple"] as const) {
      for (const isScoped of [false, true]) {
        const cards = html(React.createElement(ProjectMoneyMetricCards, { moneyVisible: mv, density, isScoped, totals, unassignedCost: 9000 }));
        assert.doesNotMatch(cards, MONEY, `${role} ${density} scoped=${isScoped}: money cards absent: ${cards}`);
        assert.doesNotMatch(cards, /Unassigned|stock replenishment|unlinked spend/, `${role}: money notes and Unassigned stay hidden`);
        if (density === "detailed" || !mv) assert.match(cards, /Metres/, "the metres card still shows");
      }
    }
    assert.equal(html(React.createElement(ProjectCardProfit, { moneyVisible: mv, profit: 0 })), "", `${role}: no card-view profit line`);
    const cols = projectRegisterMoneyColumns(mv);
    assert.deepEqual(cols, ["Last plod"], `${role}: no money columns`);
    const cells = projectRegisterMoneyCells(row, mv, "Dec 5");
    assert.equal(cells.length, cols.length, "cells line up with columns");
    assert.doesNotMatch(cellsText(cells), MONEY, `${role}: no money cells`);
  }
}

for (const role of ["OFFICE", "ADMIN", "MANAGER"] as const) {
  const mv = pageMoneyVisible(role, DEFAULT_COST_VISIBILITY[role]);
  assert.equal(mv, true, `${role}: money visible by default`);
  const cards = html(React.createElement(ProjectMoneyMetricCards, { moneyVisible: mv, density: "detailed", isScoped: false, totals: { ...totals, revenue: 1000, cost: 400, profit: 600, margin: 60 }, unassignedCost: 9000 }));
  for (const label of ["Project Revenue", "Project Costs", "Project Profit", "60.0% margin", "Unassigned"]) assert.ok(cards.includes(label), `${role}: ${label} shown`);
  assert.match(cards, /9,000/, `${role}: Unassigned amount shown`);
  assert.match(cards, /Project Costs include only spend linked to the projects listed here/, `${role}: Project Costs includes/excludes note`);
  assert.match(cards, /Stock replenishment and unlinked spend are left out/, `${role}: Project Costs excludes stock and unlinked spend`);
  const scoped = html(React.createElement(ProjectMoneyMetricCards, { moneyVisible: mv, density: "detailed", isScoped: true, totals, unassignedCost: 9000 }));
  for (const label of ["Revenue (Scope)", "Costs (Scope)", "Profit (Scope)", "Unassigned"]) assert.ok(scoped.includes(label), `${role}: ${label} shown`);
  assert.match(html(React.createElement(ProjectCardProfit, { moneyVisible: mv, profit: 600 })), /Profit/);
  assert.deepEqual(projectRegisterMoneyColumns(mv), ["Revenue", "Cost", "Profit"]);
  const cells = projectRegisterMoneyCells({ ...row, revenue: 1000, cost: 400, profit: 600 }, mv, "Dec 5");
  assert.equal(cells.length, 3);
  assert.match(cellsText(cells), /1,000/);
  // Toggle OFF takes money away from a finance:view role too.
  assert.equal(pageMoneyVisible(role, false), false);
  assert.doesNotMatch(html(React.createElement(ProjectMoneyMetricCards, { moneyVisible: false, density: "detailed", isScoped: false, totals, unassignedCost: 9000 })), MONEY);
  assert.doesNotMatch(html(React.createElement(ProjectMoneyMetricCards, { moneyVisible: false, density: "detailed", isScoped: false, totals, unassignedCost: 9000 })), /Unassigned|stock replenishment/);
}

// The page renders money only through these helpers: no other currency formatting on /projects.
const page = readFileSync("src/app/projects/page.tsx", "utf8");
for (const use of ["<ProjectMoneyMetricCards", "<ProjectCardProfit", "projectRegisterMoneyColumns(moneyVisible)", "projectRegisterMoneyCells(row, moneyVisible,"]) {
  assert.ok(page.includes(use), `page uses ${use}`);
}
assert.ok(!page.includes("formatCurrency("), "no currency formatting left in projects/page.tsx outside the gated helpers");
assert.ok(!/["']Revenue["']|Project Revenue|Revenue \(Scope\)/.test(page), "no money labels left in projects/page.tsx");

console.log("projects page money gate passed: Field/Staff/Mechanic render no money cards, margin, profit line or columns (even with costs ON); Office/Admin/Manager still do");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
