import { isoDay, pickCardRows } from "@/lib/billing/rate-history";
import Link from "next/link";
import { notFound } from "next/navigation";

import { ClearIcon } from "@/components/clear/clear-icon";
import { ClearPageHeader } from "@/components/clear/page-header";
import { AccessGate } from "@/components/layout/access-gate";
import { ProjectCloseAction } from "@/components/modules/project-close-action";
import { DensityView } from "@/components/layout/density-view";
import { ProjectSimpleMoney } from "@/components/modules/project-simple-summary";
import { Card } from "@/components/ui/card";
import { canAccess } from "@/lib/auth/permissions";
import {
  holeDepths,
  metresPerWeek,
  overviewStatusPill,
  projectOverviewLinks,
  recentReportRows
} from "@/lib/project-overview";
import { DataTable } from "@/components/ui/table";
import { formatCurrency, formatNumber } from "@/lib/utils";
import { requirePagePermission } from "@/lib/auth/page-session";
import { pageMoneyVisible, projectPageMoney, projectPageQuery } from "@/lib/cost-visibility-pages";
import { canSeeCosts } from "@/lib/cost-visibility-server";
import { prisma } from "@/lib/prisma";
import { formatProjectContractRateDisplay } from "@/lib/project-contract-display";
import { resolveProjectOperationalStatus, scheduledProjectCloseout } from "@/lib/project-status-policy";
import { ProjectRecordDrilling } from "./project-record-drilling";
import { ProjectDetailedGrid } from "./project-detailed-grid";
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
  // dec4 §1 cost toggle, decided on the server BEFORE any query: when costs are hidden the contract fields and the rate-line rates are never selected.
  const costsVisible = pageMoneyVisible(session.role, await canSeeCosts(session.role)); // F-ST1: finance:view AND the toggle
  const shape = projectPageQuery(costsVisible);
  const found = await prisma.project.findUnique({
    where: { id: projectId },
    omit: shape.omit,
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
        select: shape.rateLineSelect
      }
    }
  });
  // Hidden costs: the money fields were not read, so they are absent; every use below is behind money.visible.
  const project = found as (NonNullable<typeof found> & { contractRatePerM: number; billingRateItems: Array<NonNullable<typeof found>["billingRateItems"][number] & { unitRate: number }> }) | null;

  if (!project) {
    notFound();
  }

  // Dated rate history: one line per item code (the one in force today) in the setup summary.
  project.billingRateItems = pickCardRows(project.billingRateItems, new Date().toISOString().slice(0, 10), isoDay(project.startDate));
  const spendingHref = `/spending?workspace=project&projectId=${encodeURIComponent(project.id)}`;
  const status = resolveProjectOperationalStatus(project);
  const closedAt = project.closedAt ?? scheduledProjectCloseout(project.endDate);
  const drillingReportsHref = `${spendingHref}&view=drilling-reports`;
  // dec4 §1 cost toggle, decided on the server: when costs are hidden no rate or contract value is rendered or passed to a client component.
  const money = projectPageMoney(project, costsVisible);

  const canRecordDrilling = status === "ACTIVE" && Boolean(project.assignedRig || project.backupRig) && canAccess(session.role, "drilling:submit");
  const canManage = canAccess(session.role, "projects:manage");
  const links = projectOverviewLinks({ projectId: project.id, money: money.visible, canManage, shiftLog: true });
  const setupHref = links.find((link) => link.key === "setup")?.href ?? null;
  const statusPill = overviewStatusPill(status);

  // Scout F-RA8: approved metres, recent reports and holes for the mockup dashboard (no money fields).
  const overviewReports = await prisma.drillReport.findMany({
    where: { projectId: project.id },
    select: {
      date: true,
      holeNumber: true,
      totalMetersDrilled: true,
      workHours: true,
      toMeter: true,
      approvalStatus: true
    },
    orderBy: { date: "desc" },
    take: 200
  });
  // Totals over ALL approved reports (the list above is only the newest 200, for the charts and the table).
  const approvedTotals = await prisma.drillReport.aggregate({
    where: { projectId: project.id, approvalStatus: "APPROVED" },
    _sum: { totalMetersDrilled: true, workHours: true },
    _count: { _all: true }
  });
  const metres = Math.round((approvedTotals._sum.totalMetersDrilled ?? 0) * 100) / 100;
  const hours = approvedTotals._sum.workHours ?? 0;
  const approvedCount = approvedTotals._count._all;
  const week = metresPerWeek(overviewReports);
  const recent = recentReportRows(overviewReports);
  const holes = holeDepths(overviewReports);
  const rigs = [project.assignedRig?.rigCode, project.backupRig?.rigCode].filter((code): code is string => Boolean(code));
  // Mockup tile text: "$790/m" rather than the setup page's "$790.00 / metre".
  const rateLabel = money.visible ? formatProjectContractRateDisplay(project).replace(" / metre", "/m").replace(" / meter", "/m").replace(" / day", "/day") : null;

  const recordPhone = canRecordDrilling ? (
    <ProjectRecordDrilling projectId={project.id} reportsHref={drillingReportsHref} variant="phone" />
  ) : null;

  const linksCard = (
    <ul className="cl-card overflow-hidden">
      {links.map((link) => (
        <li key={link.key} className="border-b border-clear-hairline/60 last:border-b-0">
          <Link href={link.href} className="flex min-h-[52px] items-center justify-between px-5 text-[16px] text-clear-text">
            {link.label}
            <ClearIcon name="chev" size={18} className="text-clear-muted" />
          </Link>
        </li>
      ))}
    </ul>
  );

  const header = (
    <ClearPageHeader
      title={project.name}
      eyebrow={
        <Link href="/projects" className="cl-hit inline-flex min-h-[44px] items-center gap-1 lg:hidden">
          Projects <ClearIcon name="chev" size={14} /> {project.client.name}
        </Link>
      }
      sub={
        <>
          <span className="hidden lg:inline">{project.client.name} · {project.location} · {statusPill.label}</span>
          <span className="inline-flex items-center gap-1.5 lg:hidden">
            {project.location}
            <span aria-hidden className={`ml-1 inline-block h-2 w-2 rounded-full ${statusPill.tone === "green" ? "bg-[#34C759]" : "bg-[#C7C7CC]"}`} />
            {statusPill.label}
          </span>
        </>
      }
      action={canRecordDrilling ? <ProjectRecordDrilling projectId={project.id} reportsHref={drillingReportsHref} variant="header" /> : null}
      dates={false}
    />
  );

  // Simple (every phone, and laptops set to Simple): profit + budget + links, or a metres card when money is off. ONE main action sits in the header (laptop) / full width (phone).
  const simple = (
    <div className="gf-page-stack" data-testid="project-simple">
      {header}
      {recordPhone}
      {money.visible ? (
        <AccessGate permission="finance:view">
          <ProjectSimpleMoney
            projectId={project.id}
            metres={metres}
            rateLabel={rateLabel ?? "-"}
            setupHref={setupHref}
            links={<nav aria-label="Project links" data-testid="project-links">{linksCard}</nav>}
          />
        </AccessGate>
      ) : (
        <>
          <section aria-label="Metres drilled" data-testid="project-metres-card" className="cl-card p-4 md:p-6">
            <p className="cl-cap">Metres drilled</p>
            <p className="cl-num mt-1 text-[40px] font-semibold leading-tight">{formatNumber(metres)} m</p>
            <p className="cl-sub mt-1">{formatNumber(approvedCount)} approved report{approvedCount === 1 ? "" : "s"} · {hours.toFixed(1)} hours</p>
          </section>
          <nav aria-label="Project links" data-testid="project-links">{linksCard}</nav>
        </>
      )}
    </div>
  );

  // Detailed (laptop only): the mockup dashboard grid, then project details / billing / shift log / End project early behind More details.
  const detailed = (
    <div className="gf-page-stack" data-testid="project-detailed">
      {header}
      <ProjectDetailedGrid
        projectId={project.id}
        money={money.visible}
        rateLabel={money.visible ? rateLabel : null}
        metres={metres}
        hours={hours}
        reportCount={approvedCount}
        week={week}
        recent={recent}
        holes={holes}
        rigs={rigs}
        reportsHref={drillingReportsHref}
      />
      <details className="cl-card p-4 md:p-6">
        <summary className="flex min-h-[44px] cursor-pointer items-center font-semibold">More details</summary>
        <div className="mt-4 grid gap-4">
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
                ["Project status", statusPill.label],
                ["Assigned rig", project.assignedRig?.rigCode || "Unassigned"],
                ["Backup rig", project.backupRig?.rigCode || "Unassigned"],
                ["Project type", formatProjectType(project.contractType)],
                ...(money.visible ? [["Contract rate", formatProjectContractRateDisplay(project)]] : []), // no placeholder dollar row for a viewer without money access
                ["Start date", formatDate(project.startDate)],
                ["Scheduled end date", project.endDate ? formatDate(project.endDate) : "-"],
                ...(closedAt ? [["Closed on", formatDate(closedAt)]] : []),
                ["Description", project.description || "-"]
              ]}
            />
          </Card>
          <Card title="Active billing setup">
            {project.billingRateItems.length > 0 ? (
              <DataTable
                compact
                columns={money.visible ? ["Line", "Stage / Depth", "Unit", "Rate"] : ["Line", "Stage / Depth", "Unit"]}
                rows={project.billingRateItems.map((line) => [
                  line.label || line.itemCode,
                  formatStageDepth(line.drillingStageLabel, line.depthBandStartM, line.depthBandEndM),
                  line.unit,
                  ...(money.visible ? [formatCurrency(money.rateOf(line) ?? 0)] : [])
                ])}
              />
            ) : (
              <p className="text-sm text-ink-600">
                No active billing lines are configured for this project yet.
              </p>
            )}
          </Card>
          {status !== "COMPLETED" ? <ProjectCloseAction projectId={project.id} /> : null}
        </div>
      </details>
    </div>
  );

  return (
    <AccessGate denyBehavior="redirect" permission="projects:view">
      <DensityView simple={simple} detailed={detailed} />
    </AccessGate>
  );
}

function formatProjectType(value: ContractType) {
  if (value === "PER_METER") {
    return "Per metre";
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

function formatDate(value: Date) {
  return value.toISOString().slice(0, 10);
}

export default withCompanyRequest(ProjectWorkspacePage);
