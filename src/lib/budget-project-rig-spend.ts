import type {
  ApprovedExpenseRowInput,
  ApprovedMovementRowInput,
  ApprovedRequisitionContextRowInput,
  ClassifiedApprovedSpendRow
} from "@/lib/approved-spend-classification";
import {
  buildProjectRigCostBasis,
  resolveProjectCostName,
  resolveRigCostName,
  UNASSIGNED_PROJECT_ID,
  UNASSIGNED_RIG_ID,
  type ProjectRigNames
} from "@/lib/project-rig-cost-basis";

interface BudgetSpend {
  id: string;
  name: string;
  spend: number;
}

interface BudgetCreditInputs {
  recognizedExpenses: Pick<ApprovedExpenseRowInput, "id" | "amount" | "projectId" | "rigId">[];
  movements: ApprovedMovementRowInput[];
  requisitionContexts: ApprovedRequisitionContextRowInput[];
}

export function buildBudgetSpendByProjectAndRig(
  classifiedRows: ClassifiedApprovedSpendRow[],
  names: ProjectRigNames,
  creditInputs?: BudgetCreditInputs
) {
  const spendByProject = new Map<string, BudgetSpend>();
  const spendByRig = new Map<string, BudgetSpend>();
  const { included } = buildProjectRigCostBasis(classifiedRows);

  function addSpend(projectId: string, rigId: string, amount: number) {
    const project = spendByProject.get(projectId) ?? {
      id: projectId,
      name: resolveProjectCostName(projectId, names),
      spend: 0
    };
    project.spend += amount;
    spendByProject.set(projectId, project);

    const rig = spendByRig.get(rigId) ?? {
      id: rigId,
      name: resolveRigCostName(rigId, names),
      spend: 0
    };
    rig.spend += amount;
    spendByRig.set(rigId, rig);
  }

  for (const { projectId, rigId, amount } of included) {
    addSpend(projectId, rigId, amount);
  }

  if (creditInputs) {
    const credits = creditInputs.recognizedExpenses.filter(({ amount }) => amount < 0);
    const creditIds = new Set(credits.map(({ id }) => id));
    const movementsByExpenseId = new Map<string, ApprovedMovementRowInput[]>();
    for (const movement of creditInputs.movements) {
      if (!movement.expenseId || !creditIds.has(movement.expenseId)) {
        continue;
      }
      const movements = movementsByExpenseId.get(movement.expenseId) ?? [];
      movements.push(movement);
      movementsByExpenseId.set(movement.expenseId, movements);
    }

    const requisitionByExpenseId = new Map<string, ApprovedRequisitionContextRowInput>();
    for (const requisition of creditInputs.requisitionContexts) {
      if (requisition.expenseId && creditIds.has(requisition.expenseId)) {
        requisitionByExpenseId.set(requisition.expenseId, requisition);
      }
    }

    for (const credit of credits) {
      if (!creditIds.delete(credit.id)) {
        continue;
      }
      const requisition = requisitionByExpenseId.get(credit.id);
      const movements = movementsByExpenseId.get(credit.id);
      const projectId =
        credit.projectId || requisition?.projectId ||
        movements?.find((movement) => movement.projectId)?.projectId || UNASSIGNED_PROJECT_ID;
      const rigId =
        credit.rigId || requisition?.rigId ||
        movements?.find((movement) => movement.rigId)?.rigId || UNASSIGNED_RIG_ID;
      addSpend(projectId, rigId, credit.amount);
    }
  }

  return { spendByProject, spendByRig };
}
