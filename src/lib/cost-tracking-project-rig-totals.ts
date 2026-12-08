import type { ClassifiedApprovedSpendRow } from "@/lib/approved-spend-classification";

export const UNASSIGNED_PROJECT_ID = "__unassigned_project__";
export const UNASSIGNED_RIG_ID = "__unassigned_rig__";

interface ProjectTotals {
  totalRecognizedCost: number;
  maintenanceLinkedCost: number;
  inventoryPurchaseCost: number;
  expenseOnlyCost: number;
}

interface RigTotals {
  totalRecognizedCost: number;
  maintenanceCost: number;
  inventoryPartsCost: number;
  otherExpenseCost: number;
}

export function buildProjectRigCostTotals(classifiedRows: ClassifiedApprovedSpendRow[]) {
  const projects = new Map<string, ProjectTotals>();
  const rigs = new Map<string, RigTotals>();

  for (const row of classifiedRows) {
    const projectId = row.linkedProjectId || UNASSIGNED_PROJECT_ID;
    const rigId = row.linkedRigId || UNASSIGNED_RIG_ID;
    const project = projects.get(projectId) || {
      totalRecognizedCost: 0,
      maintenanceLinkedCost: 0,
      inventoryPurchaseCost: 0,
      expenseOnlyCost: 0
    };
    const rig = rigs.get(rigId) || {
      totalRecognizedCost: 0,
      maintenanceCost: 0,
      inventoryPartsCost: 0,
      otherExpenseCost: 0
    };
    projects.set(projectId, project);
    rigs.set(rigId, rig);

    // GEV-97 follows project-expense-policy: stock replenishment excluded until issued.
    if (row.purposeBucket === "STOCK_REPLENISHMENT") {
      project.inventoryPurchaseCost += row.amount;
      rig.inventoryPartsCost += row.amount;
      continue;
    }

    project.totalRecognizedCost += row.amount;
    rig.totalRecognizedCost += row.amount;
    if (row.purposeBucket === "MAINTENANCE_COST" || row.purposeBucket === "BREAKDOWN_COST") {
      project.maintenanceLinkedCost += row.amount;
      rig.maintenanceCost += row.amount;
    } else {
      project.expenseOnlyCost += row.amount;
      rig.otherExpenseCost += row.amount;
    }
  }

  return { projects, rigs };
}
