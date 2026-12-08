import type { ClassifiedApprovedSpendRow } from "@/lib/approved-spend-classification";
import {
  buildProjectRigCostBasis,
  resolveProjectCostName,
  resolveRigCostName,
  type ProjectRigNames
} from "@/lib/project-rig-cost-basis";

interface BudgetSpend {
  id: string;
  name: string;
  spend: number;
}

export function buildBudgetSpendByProjectAndRig(
  classifiedRows: ClassifiedApprovedSpendRow[],
  names: ProjectRigNames
) {
  const spendByProject = new Map<string, BudgetSpend>();
  const spendByRig = new Map<string, BudgetSpend>();
  const { included } = buildProjectRigCostBasis(classifiedRows);

  for (const { projectId, rigId, amount } of included) {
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

  return { spendByProject, spendByRig };
}
