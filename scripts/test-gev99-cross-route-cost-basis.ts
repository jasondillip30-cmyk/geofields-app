import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { buildGev99Fixture } from "./gev99-cost-basis-fixture";

let failures = 0;

function check(label: string, assertion: () => void) {
  try {
    assertion();
    console.log(`PASS ${label}`);
  } catch (error) {
    failures++;
    console.error(`FAIL ${label}: ${error instanceof Error ? error.message : error}`);
  }
}

function checkRouteCosts(
  dimension: "project" | "rig",
  expected: Record<string, number>,
  overview: ReadonlyMap<string, number>,
  reports: ReadonlyMap<string, number>,
  budgets: ReadonlyMap<string, number>
) {
  const ids = new Set([...Object.keys(expected), ...overview.keys(), ...reports.keys(), ...budgets.keys()]);
  for (const id of ids) {
    check(`${dimension} ${id} costs match across all three routes`, () => {
      assert.ok(Object.hasOwn(expected, id), `Unexpected ${dimension} id ${id}`);
      assert.deepEqual(
        { overview: overview.get(id) ?? 0, reports: reports.get(id) ?? 0, budgets: budgets.get(id) ?? 0 },
        { overview: expected[id], reports: expected[id], budgets: expected[id] }
      );
    });
  }
}

function readRoute(route: string) {
  return readFileSync(new URL(`../src/app/api/${route}/route.ts`, import.meta.url), "utf8");
}

async function main() {
  const {
    buildProjectRigCostBasis,
    UNASSIGNED_PROJECT_ID,
    UNASSIGNED_RIG_ID
  } = await import("../src/lib/project-rig-cost-basis");
  const { buildCostByProjectAndRig } = await import("../src/lib/cost-tracking-project-rig-totals");
  const { buildProjectRigProfitability } = await import("../src/lib/summary-report-project-rig");
  const { buildBudgetSpendByProjectAndRig } = await import("../src/lib/budget-project-rig-spend");

  const { classifiedRows, recognizedExpenses, reports, names, expected } = buildGev99Fixture();
  const { included, excludedStockReplenishment, attributionByExpenseId } = buildProjectRigCostBasis(classifiedRows);
  const { costByProject, costByRig } = buildCostByProjectAndRig(classifiedRows, names);
  const { projectProfitability, rigProfitability } = buildProjectRigProfitability({
    reports,
    expenses: recognizedExpenses,
    classifiedRows,
    names
  });
  const { spendByProject, spendByRig } = buildBudgetSpendByProjectAndRig(classifiedRows, names);

  checkRouteCosts(
    "project",
    expected.projectCosts,
    new Map(costByProject.map((row) => [row.id, row.totalRecognizedCost])),
    new Map(projectProfitability.map((row) => [row.id, row.expenses])),
    new Map([...spendByProject].map(([id, row]) => [id, row.spend]))
  );
  checkRouteCosts(
    "rig",
    expected.rigCosts,
    new Map(costByRig.map((row) => [row.id, row.totalRecognizedCost])),
    new Map(rigProfitability.map((row) => [row.id, row.expenses])),
    new Map([...spendByRig].map(([id, row]) => [id, row.spend]))
  );

  check("movement-only OUT counts as Bravo operating cost and the requisition links to Alpha", () => {
    assert.deepEqual(included.find((row) => row.expenseId === "link-only-out"), {
      expenseId: "link-only-out",
      amount: 400,
      purposeBucket: "OPERATING_COST",
      projectId: "prj-bravo",
      rigId: "rig-2"
    });
    assert.deepEqual(attributionByExpenseId.get("link-only-req"), { projectId: "prj-alpha", rigId: "rig-1" });
  });
  check("D-147 counts the full mixed IN and OUT maintenance expense once", () => {
    const mixed = classifiedRows.find((row) => row.expenseId === "mixed-alpha");
    assert.ok(mixed);
    const withDuplicate = buildProjectRigCostBasis([...classifiedRows, mixed]);
    assert.deepEqual(withDuplicate.included.filter((row) => row.expenseId === mixed.expenseId), [
      {
        expenseId: "mixed-alpha",
        amount: 600,
        purposeBucket: "MAINTENANCE_COST",
        projectId: "prj-alpha",
        rigId: "rig-1"
      }
    ]);
  });
  check("attribution includes every expense and uses nulls for unassigned links", () => {
    assert.deepEqual(
      new Set(attributionByExpenseId.keys()),
      new Set(classifiedRows.map((row) => row.expenseId))
    );
    assert.deepEqual(attributionByExpenseId.get("in-bravo"), { projectId: "prj-bravo", rigId: "rig-2" });
    for (const expenseId of ["plain-unassigned", "in-unassigned"]) {
      assert.deepEqual(attributionByExpenseId.get(expenseId), { projectId: null, rigId: null });
    }
    const unassigned = included.find((row) => row.expenseId === "plain-unassigned");
    assert.equal(unassigned?.projectId, UNASSIGNED_PROJECT_ID);
    assert.equal(unassigned?.rigId, UNASSIGNED_RIG_ID);
    assert.equal(spendByProject.get(UNASSIGNED_PROJECT_ID)?.name, "Unassigned Project");
    assert.equal(spendByRig.get(UNASSIGNED_RIG_ID)?.name, "Unassigned Rig");
  });
  check("project and rig inventory columns show pure stock-IN separately, including Foxtrot", () => {
    assert.deepEqual(
      excludedStockReplenishment.map((row) => row.expenseId).sort(),
      ["in-bravo", "in-foxtrot", "in-unassigned"]
    );
    for (const [id, amount] of Object.entries(expected.projectInventoryPurchases)) {
      assert.equal(costByProject.find((row) => row.id === id)?.inventoryPurchaseCost, amount, id);
    }
    for (const [id, amount] of Object.entries(expected.rigInventoryParts)) {
      assert.equal(costByRig.find((row) => row.id === id)?.inventoryPartsCost, amount, id);
    }
    assert.equal(costByProject.find((row) => row.id === "prj-foxtrot")?.totalRecognizedCost, 0);
    assert.equal(costByRig.find((row) => row.id === "rig-5")?.totalRecognizedCost, 0);
  });
  check("Reports profitability uses attributed expenses and keeps report revenue", () => {
    assert.deepEqual(projectProfitability.find((row) => row.id === "prj-bravo"), {
      id: "prj-bravo", name: "Bravo East Extension", revenue: 5000, expenses: 1400, profit: 3600, marginPercent: 72
    });
    assert.deepEqual(rigProfitability.find((row) => row.id === "rig-1"), {
      id: "rig-1", name: "GF-RIG-001", revenue: 3000, expenses: 900, profit: 2100, marginPercent: 70
    });
  });
  check("F-3 project and rig percentages each sum to approximately 100%", () => {
    const projectPercent = costByProject.reduce((sum, row) => sum + row.percentOfProjectCost, 0);
    const rigPercent = costByRig.reduce((sum, row) => sum + row.percentOfRigCost, 0);
    assert.ok(Math.abs(projectPercent - 100) <= 0.05, `Project percentages sum to ${projectPercent}`);
    assert.ok(Math.abs(rigPercent - 100) <= 0.05, `Rig percentages sum to ${rigPercent}`);
    assert.equal(costByProject.find((row) => row.id === "prj-bravo")?.percentOfProjectCost, 58.82);
    for (const row of [...costByProject, ...costByRig]) {
      assert.ok(!("percentOfTotalSpend" in row), `${row.id} still exposes percentOfTotalSpend`);
    }
  });
  check("included cost and stock replenishment reconcile to total company spend", () => {
    const includedTotal = included.reduce((sum, row) => sum + row.amount, 0);
    const excludedTotal = excludedStockReplenishment.reduce((sum, row) => sum + row.amount, 0);
    const companyTotal = classifiedRows.reduce((sum, row) => sum + row.amount, 0);
    assert.equal(includedTotal, expected.includedTotal);
    assert.equal(excludedTotal, expected.excludedTotal);
    assert.equal(companyTotal, expected.companyTotal);
    assert.equal(includedTotal + excludedTotal, companyTotal);
  });

  check("F-5 Overview imports and calls the shared totals helper and preserves company spend and trend", () => {
    const route = readRoute("cost-tracking/summary");
    assert.match(route, /\bimport\s*\{[^}]*\bbuildCostByProjectAndRig\b[^}]*\}\s*from\s*["']@\/lib\/cost-tracking-project-rig-totals["']/);
    assert.match(route, /\bbuildCostByProjectAndRig\s*\(/);
    assert.match(route, /\btotalRecognizedSpend\s*=\s*purposeTotals\.recognizedSpendTotal\b/);
    assert.match(route, /\btrendEntry\.totalRecognizedCost\s*\+=\s*row\.amount\b/);
  });
  check("F-5 Reports calls the shared profitability helper", () => {
    const route = readRoute("summary-report");
    assert.match(route, /\bbuildProjectRigProfitability\s*\(/);
    assert.doesNotMatch(route, /\bfunction\s+aggregateProjectProfitability\b/);
  });
  check("F-5 Budgets calls the shared spend helper instead of grouping by the expense's own project", () => {
    const route = readRoute("budgets/summary");
    assert.match(route, /\bbuildBudgetSpendByProjectAndRig\s*\(/);
    assert.doesNotMatch(route, /\bexpense\.projectId\s*\|\|\s*UNASSIGNED_PROJECT_ID\b/);
  });
  check("F-5 Profit Summary still attributes cost through the classified project link", () => {
    assert.match(readRoute("profit/summary"), /\bprojectId:\s*row\.linkedProjectId\b/);
  });

  console.log(`\n${failures} failed checks`);
  if (failures > 0) process.exitCode = 1;
}

void main().catch((error: unknown) => {
  console.error("FAIL GEV-99 cross-route cost basis setup:", error);
  process.exitCode = 1;
});
