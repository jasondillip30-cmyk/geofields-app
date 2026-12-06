// Q7: Overview Expenses and Projects Project Costs differ by design. Labels only — no calculation or API change.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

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
  /Project Costs on Projects leaves those out/,
  "Overview note points at Project Costs"
);
assert.match(
  dashboard,
  /!financialKpis\.hidden \? \([\s\S]*Expenses include all recognized spend/,
  "Overview note is hidden when costs are hidden"
);

assert.match(
  moneyView,
  /Project Costs include only spend linked to the projects listed here/,
  "Projects Project Costs has an includes/excludes note"
);
assert.match(
  moneyView,
  /Stock replenishment and unlinked spend are left out/,
  "Projects note excludes stock replenishment and unlinked spend"
);
assert.match(moneyView, /label="Unassigned"/, "Projects tile can show the Unassigned bucket");
assert.match(moneyView, /formatCurrency\(unassignedCost\)/, "Unassigned uses the already-returned amount");
assert.match(moneyView, /moneyVisible && density === "detailed"/, "Unassigned and the note stay behind the money gate");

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
  "Unassigned is not folded into Project Costs"
);

console.log("expense scope labels passed: includes/excludes notes and Unassigned bucket, no calculation change");
