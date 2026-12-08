import type { ClassifiedApprovedSpendRow } from "@/lib/approved-spend-classification";
import { buildProjectExpensePolicySummary } from "@/lib/project-expense-policy";

export const UNASSIGNED_PROJECT_ID = "__unassigned_project__";
export const UNASSIGNED_RIG_ID = "__unassigned_rig__";
export const UNASSIGNED_PROJECT_NAME = "Unassigned Project";
export const UNASSIGNED_RIG_NAME = "Unassigned Rig";

export interface ProjectRigNames {
  projects: Map<string, string>;
  rigs: Map<string, string>;
}

export interface CostBasisRow {
  expenseId: string;
  amount: number;
  purposeBucket: ClassifiedApprovedSpendRow["purposeBucket"];
  projectId: string;
  rigId: string;
}

export function buildProjectRigCostBasis(classifiedRows: ClassifiedApprovedSpendRow[]) {
  const policy = buildProjectExpensePolicySummary(classifiedRows);
  const included = policy.rows.map(toCostBasisRow);
  const includedExpenseIds = new Set(included.map((row) => row.expenseId));
  const excludedStockReplenishment: CostBasisRow[] = [];
  const attributionByExpenseId = new Map<string, { projectId: string | null; rigId: string | null }>();

  for (const row of classifiedRows) {
    if (attributionByExpenseId.has(row.expenseId)) {
      continue;
    }
    attributionByExpenseId.set(row.expenseId, {
      projectId: row.linkedProjectId,
      rigId: row.linkedRigId
    });
    if (!includedExpenseIds.has(row.expenseId)) {
      excludedStockReplenishment.push(toCostBasisRow(row));
    }
  }

  return { included, excludedStockReplenishment, attributionByExpenseId };
}

export function resolveProjectCostName(id: string, names: ProjectRigNames, fallback?: string) {
  return id === UNASSIGNED_PROJECT_ID ? UNASSIGNED_PROJECT_NAME : names.projects.get(id) || fallback || id;
}

export function resolveRigCostName(id: string, names: ProjectRigNames, fallback?: string) {
  return id === UNASSIGNED_RIG_ID ? UNASSIGNED_RIG_NAME : names.rigs.get(id) || fallback || id;
}

function toCostBasisRow(row: ClassifiedApprovedSpendRow): CostBasisRow {
  return {
    expenseId: row.expenseId,
    amount: row.amount,
    purposeBucket: row.purposeBucket,
    projectId: row.linkedProjectId ?? UNASSIGNED_PROJECT_ID,
    rigId: row.linkedRigId ?? UNASSIGNED_RIG_ID
  };
}
