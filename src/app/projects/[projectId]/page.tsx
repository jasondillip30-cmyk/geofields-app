import Link from "next/link";
import { notFound } from "next/navigation";

import { AccessGate } from "@/components/layout/access-gate";
import { ProjectFinancialOverview } from "@/components/modules/project-financial-overview";
import { ProjectCloseAction } from "@/components/modules/project-close-action";
import { Card } from "@/components/ui/card";
import { DataTable } from "@/components/ui/table";
import { formatCurrency } from "@/lib/utils";
import { requirePagePermission } from "@/lib/auth/page-session";
import { canAccess } from "@/lib/auth/permissions";
import { prisma } from "@/lib/prisma";
import { formatProjectContractRateDisplay } from "@/lib/project-contract-display";
import { resolveProjectOperationalStatus, scheduledProjectCloseout } from "@/lib/project-status-policy";
import { ProjectRecordDrilling } from "./project-record-drilling";
import { ProjectShiftGrid } from "./project-shift-grid";
import { withCompanyRequest } from "@/lib/db/company-context";

type ContractType = "PER_METER" | "DAY_RATE" | "LUMP_SUM";

async function ProjectWorkspacePage({
  params
}: {
  params: Promise<{ projectId: string }>;
}) {
  const session = await requirePagePermission("projects:view"); // DB-checked session, role permission and company context for the scoped client
  const { projectId } = await params;
  // Rates and billing lines only for finance:view roles, decided on the server so they never reach
  // the HTML or RSC payload for Field/Staff (Sentinel L14). AccessGate alone does not hide props.
  const showRates = canAccess(session.role, "finance:view");
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    include: {
      client: true,
      assignedRig: {
        select: {
          rigCode: true
        }
      },
      backupRig: {
        select: {
          rigCode: true
        }
      },
      billingRateItems: {
        where: {
          isActive: true
        },
        orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        select: {
          itemCode: true,
          label: true,
          unit: true,
          unitRate: true,
          drillingStageLabel: true,
          depthBandStartM: true,
          depthBandEndM: true
        }
      }
    }
  });

  if (!project) {
    notFound();
  }

  const spendingHref = `/spending?workspace=project&projectId=${encodeURIComponent(project.id)}`;
  const status = resolveProjectOperationalStatus(project);
  const closedAt = project.closedAt ?? scheduledProjectCloseout(project.endDate);
  const drillingReportsHref = `${spendingHref}&view=drilling-reports`;
  const primaryContractRate =
    project.billingRateItems.find((line) => line.unit.toLowerCase() === "meter")?.unitRate ||
    project.contractRatePerM;

  return (
    <AccessGate denyBehavior="redirect" permission="projects:view">
      <div className="gf-page-stack">
        <section className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-2xl text-ink-900">{project.name}</h2>
            <p className="text-sm text-ink-600">
              {project.client.name} • {project.location}
            </p>
          </div>
          <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
            {status === "ACTIVE" && (project.assignedRig || project.backupRig) && (
              <AccessGate permission="drilling:submit">
                <ProjectRecordDrilling projectId={project.id} reportsHref={drillingReportsHref} />
              </AccessGate>
            )}
            <Link
              href={spendingHref}
              className="rounded-md border border-slate-200 px-3 py-1.5 text-sm font-medium text-ink-700 hover:bg-slate-50"
            >
              Open Spending
            </Link>
            <Link
              href={drillingReportsHref}
              className="rounded-md border border-slate-200 px-3 py-1.5 text-sm font-medium text-ink-700 hover:bg-slate-50"
            >
              Open Drilling reports
            </Link>
            <AccessGate permission="projects:manage">
              <Link
                href={`/projects/setup?editProjectId=${project.id}`}
                className="rounded-md border border-brand-200 bg-brand-50 px-3 py-1.5 text-sm font-medium text-brand-800 hover:bg-brand-100"
              >
                Edit project setup
              </Link>
            </AccessGate>
            {status !== "COMPLETED" && <ProjectCloseAction projectId={project.id} />}
            <Link href="/projects" className="text-sm text-brand-700 underline-offset-2 hover:underline">
              Back to projects
            </Link>
          </div>
        </section>

        {showRates && (
          <AccessGate permission="finance:view">
            <ProjectFinancialOverview projectId={project.id} contractRate={primaryContractRate} />
          </AccessGate>
        )}

        <AccessGate permission="drilling:view">
          <ProjectShiftGrid key={project.id} projectId={project.id} reportsHref={drillingReportsHref} />
        </AccessGate>

        <Card title="Project details">
          <DataTable
            compact
            columns={["Detail", "Value"]}
            rows={[
              ["Project", project.name],
              ["Client", project.client.name],
              ["Site / location", project.location || "-"],
              ["Project status", formatStatus(status)],
              ["Assigned rig", project.assignedRig?.rigCode || "Unassigned"],
              ["Backup rig", project.backupRig?.rigCode || "Unassigned"],
              ["Project type", formatProjectType(project.contractType)],
              ...(showRates ? [["Contract rate", formatProjectContractRateDisplay(project)]] : []),
              ["Start date", formatDate(project.startDate)],
              ["Scheduled end date", project.endDate ? formatDate(project.endDate) : "-"],
              ...(closedAt ? [["Closed on", formatDate(closedAt)]] : []),
              ["Description", project.description || "-"]
            ]}
          />
        </Card>

        {showRates && (
          <Card title="Active billing setup">
            {project.billingRateItems.length > 0 ? (
              <DataTable
                compact
                columns={["Line", "Stage / Depth", "Unit", "Rate"]}
                rows={project.billingRateItems.map((line) => [
                  line.label || line.itemCode,
                  formatStageDepth(line.drillingStageLabel, line.depthBandStartM, line.depthBandEndM),
                  line.unit,
                  formatCurrency(line.unitRate)
                ])}
              />
            ) : (
              <p className="text-sm text-ink-600">
                No active billing lines are configured for this project yet.
              </p>
            )}
          </Card>
        )}
      </div>
    </AccessGate>
  );
}

function formatProjectType(value: ContractType) {
  if (value === "PER_METER") {
    return "Per meter";
  }
  if (value === "DAY_RATE") {
    return "Day rate";
  }
  return "Lump sum";
}

function formatStageDepth(stageLabel: string | null, startM: number | null, endM: number | null) {
  const cleanedStage = stageLabel?.trim() || "";
  const hasBand = Number.isFinite(startM) || Number.isFinite(endM);
  if (!cleanedStage && !hasBand) {
    return "—";
  }
  if (cleanedStage && hasBand) {
    return `${cleanedStage} • ${formatDepthBand(startM, endM)}`;
  }
  if (cleanedStage) {
    return cleanedStage;
  }
  return formatDepthBand(startM, endM);
}

function formatDepthBand(startM: number | null, endM: number | null) {
  const start = Number.isFinite(startM) ? Number(startM) : null;
  const end = Number.isFinite(endM) ? Number(endM) : null;
  if (start === null && end === null) {
    return "—";
  }
  if (start !== null && end !== null) {
    return `${start}-${end}m`;
  }
  if (start !== null) {
    return `${start}m+`;
  }
  return `Up to ${end}m`;
}

function formatStatus(value: string) {
  return value
    .toLowerCase()
    .split("_")
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : part))
    .join(" ");
}

function formatDate(value: Date) {
  return value.toISOString().slice(0, 10);
}

export default withCompanyRequest(ProjectWorkspacePage);
