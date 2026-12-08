import type { ClassifiedApprovedSpendRow } from "@/lib/approved-spend-classification";
import { prisma } from "@/lib/prisma";
import type { ProjectRigNames } from "@/lib/project-rig-cost-basis";

export async function loadProjectRigNames(
  classifiedRows: ClassifiedApprovedSpendRow[],
  known?: Partial<ProjectRigNames>
): Promise<ProjectRigNames> {
  const projects = new Map(known?.projects);
  const rigs = new Map(known?.rigs);
  const projectIds = new Set<string>();
  const rigIds = new Set<string>();
  for (const { linkedProjectId, linkedRigId } of classifiedRows) {
    if (linkedProjectId && !projects.has(linkedProjectId)) {
      projectIds.add(linkedProjectId);
    }
    if (linkedRigId && !rigs.has(linkedRigId)) {
      rigIds.add(linkedRigId);
    }
  }

  const [linkedProjects, linkedRigs] = await Promise.all([
    projectIds.size
      ? prisma.project.findMany({
          where: { id: { in: [...projectIds] } },
          select: { id: true, name: true }
        })
      : [],
    rigIds.size
      ? prisma.rig.findMany({
          where: { id: { in: [...rigIds] } },
          select: { id: true, rigCode: true }
        })
      : []
  ]);
  for (const project of linkedProjects) {
    projects.set(project.id, project.name);
  }
  for (const rig of linkedRigs) {
    rigs.set(rig.id, rig.rigCode);
  }
  return { projects, rigs };
}
