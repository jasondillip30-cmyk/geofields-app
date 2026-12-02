import { prisma } from "@/lib/prisma";

function normalize(value: string | null | undefined) {
  return (value || "").trim().toLowerCase();
}

/**
 * Field usage requests (Jason, 2026-12-01 19:28 CST): a Field worker may only ask for stock on a
 * project they are assigned to. There is no project-assignment table, so (without a schema change)
 * a Field user counts as assigned when either:
 *  - they are on the project's crew roster: an active crew-pay plan names them (only the fact is
 *    read, never the amount), or
 *  - their employee "Current assignment" names the project (id or name) or one of its rigs (rig code).
 */
export async function isUserAssignedToProject(userId: string, projectId: string, today = new Date()) {
  const [user, project] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { currentAssignment: true } }),
    prisma.project.findUnique({
      where: { id: projectId },
      select: {
        id: true,
        name: true,
        assignedRig: { select: { rigCode: true } },
        backupRig: { select: { rigCode: true } }
      }
    })
  ]);
  if (!user || !project) return false;

  const assignment = normalize(user.currentAssignment);
  if (assignment) {
    const matches = [project.id, project.name, project.assignedRig?.rigCode, project.backupRig?.rigCode].map(normalize);
    if (matches.some((value) => value && value === assignment)) return true;
  }

  const startOfToday = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
  const crewPlan = await prisma.projectOperatingCostPlan.findFirst({
    where: {
      projectId,
      kind: "CREW_PAY",
      employeeId: userId,
      startsOn: { lte: startOfToday },
      OR: [{ endsOn: null }, { endsOn: { gte: startOfToday } }]
    },
    select: { id: true }
  });
  return Boolean(crewPlan);
}
