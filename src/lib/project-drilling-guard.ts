import type { Prisma } from "@prisma/client";
import { resolveProjectOperationalStatus, type ProjectOperationalStatus } from "@/lib/project-status-policy";
import { requireCompanyId } from "@/lib/db/company-context";
import type { ScopedTransactionClient } from "@/lib/db/scoped-prisma";

export class ProjectClosedForDrillingError extends Error {
  constructor() {
    super("Only active projects can receive daily drilling reports.");
  }
}

export async function assertActiveProjectForDrilling(tx: ScopedTransactionClient, projectId: string) {
  // Share the project row lock with other submissions, while blocking concurrent closeout.
  const companyId = requireCompanyId("project drilling guard");
  const [project] = await tx.$queryRaw<Array<{
    status: ProjectOperationalStatus;
    endDate: Date | null;
    closedAt: Date | null;
  }>>`SELECT status::text, "endDate", "closedAt" FROM "Project" WHERE id = ${projectId} AND "companyId" = ${companyId} FOR SHARE`;
  if (!project || resolveProjectOperationalStatus(project) !== "ACTIVE") {
    throw new ProjectClosedForDrillingError();
  }
}
