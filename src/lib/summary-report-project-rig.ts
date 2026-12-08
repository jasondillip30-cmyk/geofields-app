import type { ClassifiedApprovedSpendRow } from "@/lib/approved-spend-classification";
import {
  buildProjectRigCostBasis,
  resolveProjectCostName,
  resolveRigCostName,
  type ProjectRigNames
} from "@/lib/project-rig-cost-basis";

interface Report {
  projectId: string;
  rigId: string;
  billableAmount: number;
  project: { name: string };
  rig: { rigCode: string };
}

interface Expense {
  id: string;
  project: { name: string } | null;
  rig: { rigCode: string } | null;
}

interface NamedId {
  id: string;
  name: string;
}

interface AttributedExpense {
  amount: number;
  project: NamedId;
  rig: NamedId;
}

export interface ExpenseAggregate extends NamedId {
  amount: number;
}

interface ProfitabilityAggregate extends NamedId {
  revenue: number;
  expenses: number;
  profit: number;
  marginPercent: number | null;
}

interface ExpenseInputs {
  expenses: Expense[];
  classifiedRows: ClassifiedApprovedSpendRow[];
  names: ProjectRigNames;
}

export function buildProjectRigProfitability({ reports, ...expenseInputs }: ExpenseInputs & { reports: Report[] }) {
  const expenses = attributeExpenses(expenseInputs);
  return {
    projectProfitability: aggregateProfitability(
      reports,
      expenses,
      (report) => ({ id: report.projectId, name: report.project.name }),
      (expense) => expense.project
    ),
    rigProfitability: aggregateProfitability(
      reports,
      expenses,
      (report) => ({ id: report.rigId, name: report.rig.rigCode }),
      (expense) => expense.rig
    )
  };
}

export function aggregateExpensesByRig(inputs: ExpenseInputs) {
  const map = new Map<string, ExpenseAggregate>();
  for (const { rig, amount } of attributeExpenses(inputs)) {
    map.set(rig.id, {
      ...rig,
      amount: roundCurrency((map.get(rig.id)?.amount || 0) + amount)
    });
  }
  return [...map.values()].sort((a, b) => b.amount - a.amount);
}

function attributeExpenses({ expenses, classifiedRows, names }: ExpenseInputs) {
  const { included } = buildProjectRigCostBasis(classifiedRows);
  const costsByExpenseId = new Map(included.map((row) => [row.expenseId, row]));
  const attributed: AttributedExpense[] = [];
  for (const expense of expenses) {
    const cost = costsByExpenseId.get(expense.id);
    if (!cost) {
      continue;
    }
    costsByExpenseId.delete(expense.id);
    attributed.push({
      amount: cost.amount,
      project: {
        id: cost.projectId,
        name: resolveProjectCostName(cost.projectId, names, expense.project?.name)
      },
      rig: {
        id: cost.rigId,
        name: resolveRigCostName(cost.rigId, names, expense.rig?.rigCode)
      }
    });
  }
  return attributed;
}

function aggregateProfitability(
  reports: Report[],
  expenses: AttributedExpense[],
  reportTarget: (report: Report) => NamedId,
  expenseTarget: (expense: AttributedExpense) => NamedId
) {
  const map = new Map<string, ProfitabilityAggregate>();

  for (const report of reports) {
    const target = reportTarget(report);
    const current = map.get(target.id) ?? { ...target, revenue: 0, expenses: 0, profit: 0, marginPercent: null };
    current.revenue = roundCurrency(current.revenue + report.billableAmount);
    map.set(target.id, current);
  }

  for (const expense of expenses) {
    const target = expenseTarget(expense);
    const current = map.get(target.id) ?? { ...target, revenue: 0, expenses: 0, profit: 0, marginPercent: null };
    current.expenses = roundCurrency(current.expenses + expense.amount);
    map.set(target.id, current);
  }

  for (const current of map.values()) {
    current.profit = roundCurrency(current.revenue - current.expenses);
    current.marginPercent = marginPercent(current.profit, current.revenue);
  }
  return [...map.values()].sort((a, b) => b.profit - a.profit);
}

export function marginPercent(profit: number, revenue: number) {
  if (revenue <= 0) {
    return null;
  }
  return roundCurrency((profit / revenue) * 100);
}

export function roundCurrency(value: number) {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}
