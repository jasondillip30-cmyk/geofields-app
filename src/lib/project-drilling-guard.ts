import { Prisma } from "@prisma/client";
import { resolveProjectOperationalStatus, type ProjectOperationalStatus } from "@/lib/project-status-policy";
import { rawScoped } from "@/lib/db/raw-scoped";
import type { ScopedTransactionClient } from "@/lib/db/scoped-prisma";

export class ProjectClosedForDrillingError extends Error {
  constructor() {
    super("Only active projects can receive daily drilling reports.");
  }
}

export async function assertActiveProjectForDrilling(tx: ScopedTransactionClient, projectId: string) {
  // Share the project row lock with other submissions, while blocking concurrent closeout.
  const [project] = await rawScoped<Array<{
    status: ProjectOperationalStatus;
    endDate: Date | null;
    closedAt: Date | null;
  }>>(tx, "project drilling guard", (company) =>
    Prisma.sql`SELECT status::text, "endDate", "closedAt" FROM "Project" WHERE id = ${projectId} AND ${company()} FOR SHARE`);
  if (!project || resolveProjectOperationalStatus(project) !== "ACTIVE") {
    throw new ProjectClosedForDrillingError();
  }
}
