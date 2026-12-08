import type { ClassifiedApprovedSpendRow } from "@/lib/approved-spend-classification";
import { calculatePercent, roundCurrency, type CostByProjectRow, type CostByRigRow } from "@/lib/cost-tracking";
import {
  buildProjectRigCostBasis,
  resolveProjectCostName,
  resolveRigCostName,
  type ProjectRigNames
} from "@/lib/project-rig-cost-basis";

export { UNASSIGNED_PROJECT_ID, UNASSIGNED_RIG_ID } from "@/lib/project-rig-cost-basis";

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
  const { included, excludedStockReplenishment, attributionByExpenseId } = buildProjectRigCostBasis(classifiedRows);
  const includedById = new Map(included.map((row) => [row.expenseId, row]));
  const excludedById = new Map(excludedStockReplenishment.map((row) => [row.expenseId, row]));

  // Preserve first-seen project and rig order for tied costs, including stock-only rows.
  for (const expenseId of attributionByExpenseId.keys()) {
    const includedRow = includedById.get(expenseId);
    const row = includedRow ?? excludedById.get(expenseId);
    if (!row) {
      continue;
    }
    const { projectId, rigId } = row;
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

    if (!includedRow) {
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

export function buildCostByProjectAndRig(classifiedRows: ClassifiedApprovedSpendRow[], names: ProjectRigNames) {
  const { projects, rigs } = buildProjectRigCostTotals(classifiedRows);
  const totalProjectCost = roundCurrency(
    [...projects.values()].reduce((sum, entry) => sum + entry.totalRecognizedCost, 0)
  );
  const totalRigCost = roundCurrency(
    [...rigs.values()].reduce((sum, entry) => sum + entry.totalRecognizedCost, 0)
  );

  const costByProject: CostByProjectRow[] = Array.from(projects)
    .map(([id, entry]) => {
      const totalRecognizedCost = roundCurrency(entry.totalRecognizedCost);
      return {
        id,
        name: resolveProjectCostName(id, names),
        totalRecognizedCost,
        maintenanceLinkedCost: roundCurrency(entry.maintenanceLinkedCost),
        inventoryPurchaseCost: roundCurrency(entry.inventoryPurchaseCost),
        expenseOnlyCost: roundCurrency(entry.expenseOnlyCost),
        percentOfProjectCost: calculatePercent(totalRecognizedCost, totalProjectCost)
      };
    })
    .sort((a, b) => b.totalRecognizedCost - a.totalRecognizedCost);

  const costByRig: CostByRigRow[] = Array.from(rigs)
    .map(([id, entry]) => {
      const totalRecognizedCost = roundCurrency(entry.totalRecognizedCost);
      return {
        id,
        name: resolveRigCostName(id, names),
        totalRecognizedCost,
        maintenanceCost: roundCurrency(entry.maintenanceCost),
        inventoryPartsCost: roundCurrency(entry.inventoryPartsCost),
        otherExpenseCost: roundCurrency(entry.otherExpenseCost),
        percentOfRigCost: calculatePercent(totalRecognizedCost, totalRigCost)
      };
    })
    .sort((a, b) => b.totalRecognizedCost - a.totalRecognizedCost);

  return { costByProject, costByRig };
}
