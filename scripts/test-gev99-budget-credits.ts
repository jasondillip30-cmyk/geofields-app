import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  classifyApprovedSpendRows,
  type ApprovedExpenseRowInput,
  type ApprovedMovementRowInput,
  type ApprovedRequisitionContextRowInput
} from "../src/lib/approved-spend-classification";
import { buildBudgetSpendByProjectAndRig } from "../src/lib/budget-project-rig-spend";
import { buildCostByProjectAndRig } from "../src/lib/cost-tracking-project-rig-totals";
import {
  UNASSIGNED_PROJECT_ID,
  UNASSIGNED_RIG_ID,
  type ProjectRigNames
} from "../src/lib/project-rig-cost-basis";
import { buildProjectRigProfitability } from "../src/lib/summary-report-project-rig";

type Links = Pick<ApprovedExpenseRowInput, "projectId" | "rigId">;
type BudgetCreditInputs = {
  recognizedExpenses: Pick<ApprovedExpenseRowInput, "id" | "amount" | "projectId" | "rigId">[];
  movements: ApprovedMovementRowInput[];
  requisitionContexts: ApprovedRequisitionContextRowInput[];
};

const alpha = { projectId: "prj-alpha", rigId: "rig-1" };
const bravo = { projectId: "prj-bravo", rigId: "rig-2" };
const unassigned = { projectId: null, rigId: null };
const names: ProjectRigNames = {
  projects: new Map([[alpha.projectId, "Alpha Pit"], [bravo.projectId, "Bravo East Extension"]]),
  rigs: new Map([[alpha.rigId, "GF-RIG-001"], [bravo.rigId, "GF-RIG-002"]])
};

const expense = (id: string, amount: number, links: Links): ApprovedExpenseRowInput => ({
  id,
  amount,
  date: "2026-11-30T00:00:00.000Z",
  category: "Fuel",
  subcategory: null,
  entrySource: "MANUAL",
  notes: null,
  ...links
});

const movement = (
  expenseId: string,
  movementType: "IN" | "OUT",
  links: Links,
  maintenanceRequestId: string | null = null
): ApprovedMovementRowInput => ({
  id: `${expenseId}-${movementType}`,
  expenseId,
  movementType,
  ...links,
  maintenanceRequestId,
  breakdownReportId: null
});

function buildFixture(
  expenses: ApprovedExpenseRowInput[],
  movements: ApprovedMovementRowInput[] = [],
  requisitionContexts: ApprovedRequisitionContextRowInput[] = []
) {
  const classifiedRows = classifyApprovedSpendRows({
    expenses,
    movements,
    requisitionContexts,
    maintenanceContexts: [{ id: "mr-alpha", breakdownReportId: null }],
    usageContexts: [],
    receiptContexts: []
  });
  const creditInputs: BudgetCreditInputs = {
    recognizedExpenses: expenses.map(({ id, amount, projectId, rigId }) => ({ id, amount, projectId, rigId })),
    movements,
    requisitionContexts
  };
  return { classifiedRows, creditInputs };
}

function buildBudget({ classifiedRows, creditInputs }: ReturnType<typeof buildFixture>) {
  return buildBudgetSpendByProjectAndRig(classifiedRows, names, creditInputs);
}

function assertBudgetSpend(
  { spendByProject, spendByRig }: ReturnType<typeof buildBudget>,
  { projectId, rigId }: Links,
  spend: number
) {
  assert.deepEqual(
    {
      project: spendByProject.get(projectId ?? UNASSIGNED_PROJECT_ID)?.spend,
      rig: spendByRig.get(rigId ?? UNASSIGNED_RIG_ID)?.spend
    },
    { project: spend, rig: spend }
  );
}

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

const scout = buildFixture(
  [expense("alpha-cost", 37_960, alpha), expense("syn-negative-qty", -120, alpha)],
  [movement("syn-negative-qty", "IN", alpha, "mr-alpha")]
);

check("D-150 Scout credit lowers Alpha and rig-1 budget spend to 37,840", () => {
  assertBudgetSpend(buildBudget(scout), alpha, 37_840);
});

check("Scout credit leaves Overview project and rig costs at 37,960", () => {
  const { costByProject, costByRig } = buildCostByProjectAndRig(scout.classifiedRows, names);
  assert.equal(costByProject.find((row) => row.id === alpha.projectId)?.totalRecognizedCost, 37_960);
  assert.equal(costByRig.find((row) => row.id === alpha.rigId)?.totalRecognizedCost, 37_960);
});

check("Scout credit leaves Reports expenses at 37,960 and profit at 2,040 for Alpha and rig-1", () => {
  const { classifiedRows, creditInputs } = scout;
  const { projectProfitability, rigProfitability } = buildProjectRigProfitability({
    reports: [{ ...alpha, billableAmount: 40_000, project: { name: "Alpha Pit" }, rig: { rigCode: "GF-RIG-001" } }],
    expenses: creditInputs.recognizedExpenses.map((entry) => ({
      ...entry,
      project: { name: "Alpha Pit" },
      rig: { rigCode: "GF-RIG-001" }
    })),
    classifiedRows,
    names
  });
  const project = projectProfitability.find((row) => row.id === alpha.projectId);
  const rig = rigProfitability.find((row) => row.id === alpha.rigId);
  assert.equal(project?.expenses, 37_960);
  assert.equal(rig?.expenses, 37_960);
  assert.equal(project?.profit, 2_040);
  assert.equal(rig?.profit, 2_040);
});

check("plain credit counts against its own project and rig", () => {
  const fixture = buildFixture([expense("plain-credit", -45, bravo)]);
  assertBudgetSpend(buildBudget(fixture), bravo, -45);
});

check("link-only credit counts against the OUT movement's project and rig", () => {
  const fixture = buildFixture(
    [expense("linked-credit", -30, unassigned)],
    [movement("linked-credit", "OUT", bravo)]
  );
  assertBudgetSpend(buildBudget(fixture), bravo, -30);
});

check("link-only credit uses requisition attribution ahead of the movement", () => {
  const fixture = buildFixture(
    [expense("requisition-credit", -20, unassigned)],
    [movement("requisition-credit", "OUT", bravo)],
    [{
      expenseId: "requisition-credit",
      requisitionCode: "REQ-ALPHA",
      type: "LIVE_PROJECT_PURCHASE",
      liveProjectSpendType: "NORMAL_EXPENSE",
      ...alpha,
      maintenanceRequestId: null,
      breakdownReportId: null
    }]
  );
  const budget = buildBudget(fixture);
  assertBudgetSpend(budget, alpha, -20);
  assert.equal(budget.spendByProject.has(bravo.projectId), false);
  assert.equal(budget.spendByRig.has(bravo.rigId), false);
});

check("unassigned credit counts in Unassigned Project and Unassigned Rig", () => {
  const budget = buildBudget(buildFixture([expense("unassigned-credit", -15, unassigned)]));
  assertBudgetSpend(budget, unassigned, -15);
  assert.equal(budget.spendByProject.get(UNASSIGNED_PROJECT_ID)?.name, "Unassigned Project");
  assert.equal(budget.spendByRig.get(UNASSIGNED_RIG_ID)?.name, "Unassigned Rig");
});

check("a zero-amount expense leaves project and rig budget spend unchanged", () => {
  const cost = expense("positive-cost", 100, alpha);
  const withoutZero = buildBudget(buildFixture([cost]));
  const withZero = buildBudget(buildFixture([cost, expense("zero", 0, alpha)]));
  assertBudgetSpend(withZero, alpha, 100);
  assert.deepEqual(withZero, withoutZero);
});

check("positive pure stock-IN is excluded from project and rig budget spend", () => {
  const fixture = buildFixture(
    [expense("stock-in", 500, alpha)],
    [movement("stock-in", "IN", alpha, "mr-alpha")]
  );
  const { spendByProject, spendByRig } = buildBudget(fixture);
  assert.equal(spendByProject.size, 0);
  assert.equal(spendByRig.size, 0);
});

check("D-147 counts the mixed IN and OUT expense once by expenseId", () => {
  const fixture = buildFixture(
    [expense("mixed", 600, alpha)],
    [movement("mixed", "IN", alpha, "mr-alpha"), movement("mixed", "OUT", alpha, "mr-alpha")]
  );
  assertBudgetSpend(buildBudget(fixture), alpha, 600);
  const mixed = fixture.classifiedRows.find((row) => row.expenseId === "mixed");
  assert.ok(mixed);
  assertBudgetSpend(buildBudget({ ...fixture, classifiedRows: [...fixture.classifiedRows, { ...mixed }] }), alpha, 600);
});

check("Budgets summary passes recognized expenses to the budget spend helper", () => {
  const route = readFileSync(new URL("../src/app/api/budgets/summary/route.ts", import.meta.url), "utf8");
  assert.match(
    route,
    /\bbuildBudgetSpendByProjectAndRig\s*\([^,()]+,[^,()]+,\s*(?:[^)]*\brecognizedExpenses\b|spendContext\s*[,)]|expenses\s*[,)]|\{[^)]*\bexpenses\b)/,
    "Expected recognized expenses in the third argument to buildBudgetSpendByProjectAndRig"
  );
});

console.log(`\n${failures} failed checks`);
if (failures > 0) process.exitCode = 1;
