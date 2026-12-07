// Exercise the Projects money gate in item data and in server-rendered markup.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { StatStrip } from "../src/components/ui/stat-strip";
import { pageMoneyVisible } from "../src/lib/cost-visibility-pages";
import { DEFAULT_COST_VISIBILITY } from "../src/lib/cost-visibility";

(globalThis as { React?: typeof React }).React = React;

async function main() {
  const page = readFileSync("src/app/projects/page.tsx", "utf8");
  for (const use of ["<StatStrip", "projectStripItems({", "<ProjectCostsNote", "<ProjectCardProfit", "projectRegisterMoneyColumns(moneyVisible)", "projectRegisterMoneyCells(row, moneyVisible,"]) {
    assert.ok(page.includes(use), `page uses ${use}`);
  }
  assert.doesNotMatch(page, /formatCurrency\(/);
  assert.doesNotMatch(page, /["'](?:Revenue|Costs?|Profit)(?: \(Scope\))?["']|Project (?:Revenue|Costs|Profit)|not linked to a project|% margin/i);

  const { ProjectCardProfit, ProjectCostsNote, projectStripItems, projectRegisterMoneyCells, projectRegisterMoneyColumns } = await import("../src/app/projects/projects-money-view");
  const totals = { revenue: 1000, cost: 400, profit: 600, meters: 120, margin: 60 };
  const zeroTotals = { revenue: 0, cost: 0, profit: 0, meters: 120, margin: 0 };
  const row = { project: { id: "test-project" }, revenue: 0, cost: 0, profit: 0 };
  const counts = { projectCount: 3, activeProjectCount: 2, assignedRigCount: 1 };
  const money = /Revenue|Costs?\b|Profit|margin|\$|Unassigned|not linked to a project|unlinked spend/i;
  const costsNote = "Costs cover only spend linked to these projects. Stock and unlinked spend show under Expenses.";
  const html = (node: React.ReactNode) => renderToStaticMarkup(React.createElement(React.Fragment, null, node));
  const cellsText = (cells: React.ReactNode[]) => cells.map((cell) => (typeof cell === "string" ? cell : html(cell))).join(" | ");
  const renderStrip = (items: ReturnType<typeof projectStripItems>) => html(React.createElement(StatStrip, { items, phoneCols: 3 }));

  function checkHidden(moneyVisible: boolean, density: "simple" | "detailed", isScoped: boolean) {
    for (const moneyTotals of [zeroTotals, totals]) {
      const items = projectStripItems({ moneyVisible, density, isScoped, totals: moneyTotals, unassignedCost: 9000, ...counts });
      assert.deepEqual(items.map(({ label, value, note }) => [label, value, note]), [
        [isScoped ? "Projects (Scope)" : "Projects", "3", "2 active"],
        ["Assigned rigs", "1", undefined],
        ...(!moneyVisible ? [[isScoped ? "Metres (scope)" : "Metres drilled", "120", undefined]] : []),
      ]);
      assert.doesNotMatch(JSON.stringify(items), money, "hidden money is absent from item data");
      assert.doesNotMatch(renderStrip(items), money, "hidden money is absent from markup");
    }
    assert.equal(html(React.createElement(ProjectCostsNote, { moneyVisible, density })), "");
  }

  for (const role of ["FIELD", "STAFF", "MECHANIC"] as const) {
    for (const costs of [DEFAULT_COST_VISIBILITY[role], true, false]) {
      const moneyVisible = pageMoneyVisible(role, costs);
      assert.equal(moneyVisible, false, `${role} costs=${costs}: no page money`);
      for (const density of ["detailed", "simple"] as const) {
        for (const isScoped of [false, true]) checkHidden(moneyVisible, density, isScoped);
      }

      assert.equal(html(React.createElement(ProjectCardProfit, { moneyVisible, profit: 0 })), "");
      const columns = projectRegisterMoneyColumns(moneyVisible);
      assert.deepEqual(columns, ["Last plod"]);
      const cells = projectRegisterMoneyCells(row, moneyVisible, "Dec 5");
      assert.equal(cells.length, columns.length);
      assert.doesNotMatch(cellsText(cells), money);
    }
  }

  for (const role of ["OFFICE", "ADMIN", "MANAGER"] as const) {
    const moneyVisible = pageMoneyVisible(role, DEFAULT_COST_VISIBILITY[role]);
    assert.equal(moneyVisible, true, `${role}: money visible by default`);
    for (const isScoped of [false, true]) {
      const items = projectStripItems({ moneyVisible, density: "detailed", isScoped, totals, unassignedCost: 9000, ...counts });
      const suffix = isScoped ? " (Scope)" : "";
      assert.deepEqual(items.map(({ label }) => label), [
        `Projects${suffix}`, "Assigned rigs", `Revenue${suffix}`, `Costs${suffix}`, `Profit${suffix}`,
        isScoped ? "Metres (scope)" : "Metres drilled", "Unassigned",
      ]);
      assert.deepEqual(items.slice(2, 5).map(({ value }) => value), ["$1,000", "$400", "$600"]);
      assert.equal(items[4].chip, "60.0% margin");
      assert.equal(items[5].chip, undefined);
      assert.match(items[6].value, /9,000/);
      assert.equal(items[6].note, "not linked to a project");
      const markup = renderStrip(items);
      for (const label of items.map(({ label }) => label)) assert.ok(markup.includes(label));
      assert.match(markup, /60\.0% margin/);
      assert.match(markup, /9,000/);
      assert.match(markup, /not linked to a project/);
      assert.ok(html(React.createElement(ProjectCostsNote, { moneyVisible, density: "detailed" })).includes(costsNote));
      checkHidden(moneyVisible, "simple", isScoped);
      checkHidden(pageMoneyVisible(role, false), "detailed", isScoped);
    }

    assert.match(html(React.createElement(ProjectCardProfit, { moneyVisible, profit: 600 })), /Profit/);
    assert.deepEqual(projectRegisterMoneyColumns(moneyVisible), ["Revenue", "Cost", "Profit"]);
    const cells = projectRegisterMoneyCells({ ...row, revenue: 1000, cost: 400, profit: 600 }, moneyVisible, "Dec 5");
    assert.equal(cells.length, 3);
    assert.match(cellsText(cells), /1,000/);
    assert.equal(pageMoneyVisible(role, false), false);
  }

  const loss = projectStripItems({
    moneyVisible: true,
    density: "detailed",
    isScoped: false,
    totals: { ...totals, profit: -100, margin: -10 },
    ...counts,
  });
  assert.equal(loss[4].tone, "danger");
  assert.match(renderStrip(loss), /gf-strip-value-danger/);
  assert.ok(!loss.some(({ label }) => label === "Unassigned"));

  console.log("Projects StatStrip money gate checks passed.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
