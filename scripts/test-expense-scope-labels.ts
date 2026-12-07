// Q7: Overview Expenses and Projects Costs cover different spend.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { ProjectCostsNote, projectStripItems } from "../src/app/projects/projects-money-view";
import { formatCurrency } from "../src/lib/utils";

(globalThis as { React?: typeof React }).React = React;

const dashboard = readFileSync("src/components/dashboard/company-dashboard-content.tsx", "utf8");
const projectsPage = readFileSync("src/app/projects/page.tsx", "utf8");
const moneyView = readFileSync("src/app/projects/projects-money-view.tsx", "utf8");

assert.match(
  dashboard,
  /Expenses include all recognized spend, including stock replenishment and costs not linked to a project/,
  "Overview Expenses has an includes/excludes note"
);
assert.match(
  dashboard,
  /\. Costs on Projects leaves those out\./,
  "Overview note points at Costs on Projects"
);
assert.match(
  dashboard,
  /!financialKpis\.hidden \? \([\s\S]*Expenses include all recognized spend/,
  "Overview note is hidden when costs are hidden"
);

assert.match(
  moneyView,
  /label: "Unassigned",\s+value: formatCurrency\(unassignedCost\),\s+note: "not linked to a project",/,
  "Unassigned formats the already-returned amount and explains what it covers"
);

const costsNote = "Costs cover only spend linked to these projects. Stock and unlinked spend show under Expenses.";
const unassignedCost = 75;
for (const moneyVisible of [true, false]) {
  for (const density of ["simple", "detailed"] as const) {
    const visibility = { moneyVisible, density };
    const items = projectStripItems({
      ...visibility,
      isScoped: false,
      totals: { revenue: 500, cost: 300, profit: 200, meters: 125, margin: 40 },
      unassignedCost,
      projectCount: 1,
      activeProjectCount: 1,
      assignedRigCount: 1,
    });
    const unassigned = items.find(({ label }) => label === "Unassigned");
    const note = renderToStaticMarkup(React.createElement(ProjectCostsNote, visibility));

    if (moneyVisible && density === "detailed") {
      assert.equal(items.find(({ label }) => label === "Costs")?.value, formatCurrency(300));
      assert.deepEqual(unassigned, {
        label: "Unassigned",
        value: formatCurrency(unassignedCost),
        note: "not linked to a project",
      });
      assert.ok(note.includes(costsNote), "Projects explains linked spend and where to find stock and unlinked spend");
    } else {
      assert.equal(unassigned, undefined, "Unassigned stays behind the money gate");
      assert.equal(note, "", "Projects Costs note stays behind the money gate");
    }
  }
}

assert.match(
  projectsPage,
  /unassigned-project/,
  "Projects page reads the existing Unassigned bucket the analytics API already returns"
);
assert.doesNotMatch(
  projectsPage,
  /formatCurrency\(/,
  "Projects page still does not format money itself"
);
assert.doesNotMatch(
  projectsPage,
  /totals\.cost \+=|cost \+= .*unassigned/,
  "Unassigned is not folded into the Projects Costs total"
);

console.log("expense scope labels passed: includes/excludes notes and Unassigned bucket, no calculation change");
