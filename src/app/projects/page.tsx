"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";

import { AccessGate } from "@/components/layout/access-gate";
import { FilterScopeBanner, hasActiveScopeFilters } from "@/components/layout/filter-scope-banner";
import { useAnalyticsFilters } from "@/components/layout/analytics-filters-provider";

import { useRole } from "@/components/layout/role-provider";
import { useViewDensity } from "@/components/layout/view-density-provider";
import { Badge } from "@/components/ui/badge";
import { Card, MetricCard } from "@/components/ui/card";
import { pageMoneyVisible } from "@/lib/cost-visibility-pages";
import { canAccess } from "@/lib/auth/permissions";
import { formatLocalDay, formatPlodDate, latestPlodDateByProject, projectRigLine } from "@/lib/projects-list";
import { ClearPageHeader } from "@/components/clear/page-header";
import { DataTable } from "@/components/ui/table";
import { formatCurrency, formatNumber } from "@/lib/utils";
import { formatProjectContractRateDisplay } from "@/lib/project-contract-display";


interface ClientOption {
  id: string;
  name: string;
}

interface RigOption {
  id: string;
  rigCode: string;
}

type ContractType = "PER_METER" | "DAY_RATE" | "LUMP_SUM";

interface ProjectRecord {
  id: string;
  name: string;
  status: string;
  location: string;
  description: string | null;
  startDate: string;
  endDate: string | null;
  contractType: ContractType;
  contractRatePerM: number;
  contractDayRate: number | null;
  contractLumpSumValue: number | null;
  assignedRigId: string | null;
  backupRigId: string | null;
  billingRateItems?: Array<{
    unit: string;
    drillingStageLabel: string | null;
    depthBandStartM: number | null;
    depthBandEndM: number | null;
    isActive: boolean;
  }>;
  client: { id: string; name: string };
  assignedRig: { id: string; rigCode: string } | null;
  backupRig: { id: string; rigCode: string } | null;
}

export default function ProjectsPage() {
  const { filters } = useAnalyticsFilters();
  const { role, costsVisible } = useRole();
  const { density } = useViewDensity();
  // Field money (Redesign A section 7): money is for a viewer with finance:view AND costs ON. Everyone else never fetches the money endpoints and
  // is never shown a revenue, cost or profit figure (or a $0 stand-in for one).
  const moneyVisible = pageMoneyVisible(role, costsVisible === true);
  const canLogPlod = Boolean(role) && canAccess(role!, "drilling:submit");
  // The crew list (mockup landing-phone / landing-desktop): someone who logs plods, sees no money and does not run projects.
  const crewList = canLogPlod && !moneyVisible && !canAccess(role!, "projects:manage");
  const [lastPlodByProject, setLastPlodByProject] = useState<Map<string, string>>(new Map());
  const [projects, setProjects] = useState<ProjectRecord[]>([]);
  const [clients, setClients] = useState<ClientOption[]>([]);
  const [rigs, setRigs] = useState<RigOption[]>([]);
  const [projectRevenueMap, setProjectRevenueMap] = useState<Map<string, number>>(new Map());
  const [projectExpenseMap, setProjectExpenseMap] = useState<Map<string, number>>(new Map());
  const [projectMetersMap, setProjectMetersMap] = useState<Map<string, number>>(new Map());
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const scopeProjectId = filters.projectId !== "all" ? filters.projectId : "";
  const isSingleProjectScope = scopeProjectId.length > 0;

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const search = new URLSearchParams();
      if (filters.from) search.set("from", filters.from);
      if (filters.to) search.set("to", filters.to);
      if (filters.projectId !== "all") {
        search.set("projectId", filters.projectId);
      } else {
        if (filters.clientId !== "all") search.set("clientId", filters.clientId);
        if (filters.rigId !== "all") search.set("rigId", filters.rigId);
      }
      const query = search.toString();
      const expenseSearch = new URLSearchParams(search);
      expenseSearch.set("basis", "project-expenses");

      const [projectsRes, clientsRes, rigsRes, revenueRes, expensesRes, drillingRes] = await Promise.all([
        fetch(`/api/projects${query ? `?${query}` : ""}`, { cache: "no-store" }),
        fetch(`/api/clients${query ? `?${query}` : ""}`, { cache: "no-store" }),
        fetch(`/api/rigs${query ? `?${query}` : ""}`, { cache: "no-store" }),
        // No money endpoint is called for a viewer without money access.
        moneyVisible ? fetch(`/api/revenue/summary${query ? `?${query}` : ""}`, { cache: "no-store" }) : Promise.resolve(null),
        moneyVisible ? fetch(`/api/expenses/analytics?${expenseSearch.toString()}`, { cache: "no-store" }) : Promise.resolve(null),
        fetch(`/api/drilling-reports${query ? `?${query}` : ""}`, { cache: "no-store" })
      ]);

      // clients is a finance-side list a Field crew may not open: a refusal is an empty list, not a crash.
      const [projectsPayload, clientsPayload, rigsPayload] = await Promise.all([
        projectsRes.json().catch(() => ({})),
        clientsRes.json().catch(() => ({})),
        rigsRes.json().catch(() => ({}))
      ]);

      setProjects((projectsPayload.data || []) as ProjectRecord[]);
      setClients(
        (clientsPayload.data || []).map((entry: { id: string; name: string }) => ({
          id: entry.id,
          name: entry.name
        }))
      );
      setRigs(
        (rigsPayload.data || []).map((entry: { id: string; rigCode: string }) => ({
          id: entry.id,
          rigCode: entry.rigCode
        }))
      );

      if (revenueRes?.ok) {
        const revenuePayload = await revenueRes.json().catch(() => null);
        const revenueByProject = Array.isArray(revenuePayload?.revenueByProject)
          ? revenuePayload.revenueByProject
          : [];
        setProjectRevenueMap(
          new Map(
            revenueByProject.map((entry: { id?: string; revenue?: number }) => [
              entry.id || "",
              Number(entry.revenue || 0)
            ])
          )
        );
      } else {
        setProjectRevenueMap(new Map());
      }

      if (expensesRes?.ok) {
        const expensesPayload = await expensesRes.json().catch(() => null);
        const expensesByProject = Array.isArray(expensesPayload?.expensesByProject)
          ? expensesPayload.expensesByProject
          : [];
        setProjectExpenseMap(
          new Map(
            expensesByProject.map((entry: { id?: string; amount?: number }) => [
              entry.id || "",
              Number(entry.amount || 0)
            ])
          )
        );
      } else {
        setProjectExpenseMap(new Map());
      }

      if (drillingRes.ok) {
        const drillingPayload = await drillingRes.json().catch(() => null);
        const reports = Array.isArray(drillingPayload?.data) ? drillingPayload.data : [];
        const metersMap = new Map<string, number>();
        for (const report of reports) {
          if (
            !report ||
            typeof report.projectId !== "string" ||
            (report.approvalStatus !== "APPROVED" && report.approvalStatus !== "SUBMITTED")
          ) {
            continue;
          }
          const projectId = report.projectId;
          const meters = Number(report.totalMetersDrilled || 0);
          metersMap.set(projectId, (metersMap.get(projectId) || 0) + meters);
        }
        setProjectMetersMap(metersMap);
        setLastPlodByProject(latestPlodDateByProject(reports));
      } else {
        setProjectMetersMap(new Map());
        setLastPlodByProject(new Map());
      }
    } finally {
      setLoading(false);
    }
  }, [filters.clientId, filters.from, filters.projectId, filters.rigId, filters.to, moneyVisible]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function deleteProject(id: string) {
    if (!window.confirm("Delete this project?")) {
      return;
    }
    setError(null);
    setNotice(null);
    const response = await fetch(`/api/projects/${id}`, { method: "DELETE" });
    if (response.ok) {
      await loadAll();
      setNotice("Project deleted.");
    } else {
      setError("Unable to delete project.");
    }
  }

  const selectedProject = useMemo(
    () => (scopeProjectId ? projects.find((project) => project.id === scopeProjectId) || null : null),
    [projects, scopeProjectId]
  );

  const selectedClientName = useMemo(() => {
    if (filters.clientId === "all") {
      return null;
    }
    return clients.find((client) => client.id === filters.clientId)?.name || null;
  }, [clients, filters.clientId]);

  const selectedRigName = useMemo(() => {
    if (filters.rigId === "all") {
      return null;
    }
    return rigs.find((rig) => rig.id === filters.rigId)?.rigCode || null;
  }, [filters.rigId, rigs]);

  const isScoped = hasActiveScopeFilters(filters);

  const projectPerformanceRows = useMemo(
    () =>
      projects.map((project) => {
        const revenue = projectRevenueMap.get(project.id) || 0;
        const cost = projectExpenseMap.get(project.id) || 0;
        const profit = revenue - cost;
        const meters = projectMetersMap.get(project.id) || 0;
        return {
          project,
          revenue,
          cost,
          profit,
          meters
        };
      }),
    [projectExpenseMap, projectMetersMap, projectRevenueMap, projects]
  );

  const totals = useMemo(() => {
    let revenue = 0;
    let cost = 0;
    let meters = 0;
    for (const row of projectPerformanceRows) {
      revenue += row.revenue;
      cost += row.cost;
      meters += row.meters;
    }
    const profit = revenue - cost;
    const margin = revenue > 0 ? (profit / revenue) * 100 : 0;
    return { revenue, cost, profit, meters, margin };
  }, [projectPerformanceRows]);

  const activeProjectCount = useMemo(
    () => projects.filter((project) => project.status === "ACTIVE").length,
    [projects]
  );

  const assignedRigCount = useMemo(
    () => projects.filter((project) => Boolean(project.assignedRigId)).length,
    [projects]
  );

  const scopedQuery = useMemo(() => {
    const params = new URLSearchParams();
    if (scopeProjectId) params.set("projectId", scopeProjectId);
    if (filters.from) params.set("from", filters.from);
    if (filters.to) params.set("to", filters.to);
    return params.toString();
  }, [filters.from, filters.to, scopeProjectId]);

  const spendingHref = scopedQuery ? `/spending?${scopedQuery}` : "/spending";
  const drillingReportsHref = scopedQuery
    ? `/spending?view=drilling-reports&${scopedQuery}`
    : "/spending?view=drilling-reports";

  return (
    <AccessGate denyBehavior="redirect" permission="projects:view">
      <div className={crewList ? "mx-auto w-full lg:w-[720px]" : "gf-page-stack"}>
        <ClearPageHeader
          title="Projects"
          sub={crewList ? <>Pick a project to log today&apos;s plod · {formatLocalDay(new Date())}</> : `${projects.length} ${projects.length === 1 ? "project" : "projects"} · ${formatLocalDay(new Date())}`}
          controls={!crewList}
          dates={!crewList}
          className={crewList ? "mt-2 lg:mt-0" : undefined}
        />
        <FilterScopeBanner
          filters={filters}
          projectLabel={selectedProject?.name || null}
          clientLabel={selectedClientName}
          rigLabel={selectedRigName}
        />
        {error ? (
          <p className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p>
        ) : null}
        {notice ? (
          <p className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
            {notice}
          </p>
        ) : null}

        {crewList ? (
          <section aria-label="Projects" data-testid="crew-project-list" className="-mt-2">
            {loading ? <p className="cl-sub mt-3">Loading projects...</p> : null}
            {!loading && projectPerformanceRows.length === 0 ? <p className="cl-sub mt-3">No projects yet.</p> : null}
            {!loading
              ? projectPerformanceRows.map((row, index) => {
                  const lastPlod = formatPlodDate(lastPlodByProject.get(row.project.id));
                  const active = row.project.status === "ACTIVE";
                  return (
                    <article key={row.project.id} className="cl-card mt-3 px-5 py-[18px]">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <Link href={`/projects/${row.project.id}`} className="cl-h-title cl-hit block">
                            {row.project.name}
                          </Link>
                          <p className="cl-sub" style={{ fontSize: 14 }}>
                            {projectRigLine(row.project) || "-"}
                          </p>
                        </div>
                        <span className={active ? "cl-pill green mt-0.5" : "cl-pill mt-0.5"}>
                          {active ? <span className="cl-dot" style={{ width: 6, height: 6 }} /> : null}
                          {formatStatus(row.project.status)}
                        </span>
                      </div>
                      <div className="mt-3.5 flex items-center justify-between gap-3">
                        <span className="cl-sub" style={{ fontSize: 14 }}>
                          {lastPlod ? `Last plod ${lastPlod}` : "No plod yet"}
                        </span>
                        {row.project.status !== "COMPLETED" ? (
                          <Link href={`/plod?projectId=${encodeURIComponent(row.project.id)}`} className={index === 0 ? "cl-btn" : "cl-btn grey"} style={{ height: 42 }}>
                            Log today&apos;s plod
                          </Link>
                        ) : null}
                      </div>
                    </article>
                  );
                })
              : null}
          </section>
        ) : isSingleProjectScope ? (
          <Card
            title="Project profile"
            action={
              <AccessGate denyBehavior="redirect" permission="projects:manage">
                <Link
                  href="/projects/setup"
                  className="rounded-md border border-brand-300 bg-brand-50 px-3 py-1.5 text-xs font-semibold text-brand-800 hover:bg-brand-100"
                >
                  New
                </Link>
              </AccessGate>
            }
          >
            {loading ? (
              <p className="text-sm text-ink-600">Loading project profile...</p>
            ) : selectedProject ? (
              <div className="space-y-4">
                <DataTable
                  compact
                  columns={["Detail", "Value"]}
                  rows={[
                    ["Project", selectedProject.name],
                    ["Client", selectedProject.client?.name || "-"],
                    ["Site / location", selectedProject.location || "-"],
                    ["Project status", formatStatus(selectedProject.status)],
                    ["Assigned rig", selectedProject.assignedRig?.rigCode || "Unassigned"],
                    ["Backup rig", selectedProject.backupRig?.rigCode || "Unassigned"],
                    ["Contract type", formatProjectType(selectedProject.contractType)],
                    ...(moneyVisible ? [["Contract rate", formatProjectContractRateDisplay(selectedProject)]] : []),
                    ["Start date", formatDateValue(selectedProject.startDate)],
                    ["End date", formatDateValue(selectedProject.endDate)],
                    ["Description", selectedProject.description || "-"]
                  ]}
                />
                <div className="flex flex-wrap gap-2">
                  <AccessGate permission="projects:manage">
                    <Link
                      href={`/projects/setup?editProjectId=${selectedProject.id}`}
                      className="rounded-md border border-brand-200 bg-brand-50 px-3 py-1.5 text-sm font-medium text-brand-800 hover:bg-brand-100"
                    >
                      Edit project setup
                    </Link>
                  </AccessGate>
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
                </div>
              </div>
            ) : (
              <p className="text-sm text-ink-700">
                The selected project was not found. Choose another project from the top bar.
              </p>
            )}
          </Card>
        ) : (
          <>
            <section className="grid gap-3 md:grid-cols-3">
              <MetricCard
                label={isScoped ? "Projects in Scope" : "Total Projects"}
                value={String(projects.length)}
              />
              <MetricCard label="Active Projects" value={String(activeProjectCount)} tone="good" />
              <MetricCard label="Assigned Rigs" value={String(assignedRigCount)} />
            </section>

            {moneyVisible && density === "detailed" ? (
              <section className="grid gap-3 md:grid-cols-4">
              <MetricCard
                label={isScoped ? "Revenue (Scope)" : "Project Revenue"}
                value={formatCurrency(totals.revenue)}
                tone="good"
              />
              <MetricCard
                label={isScoped ? "Costs (Scope)" : "Project Costs"}
                value={formatCurrency(totals.cost)}
                tone="warn"
              />
              <MetricCard
                label={isScoped ? "Profit (Scope)" : "Project Profit"}
                value={formatCurrency(totals.profit)}
                tone={totals.profit >= 0 ? "good" : "danger"}
              />
              </section>
            ) : null}
            {!moneyVisible || density === "detailed" ? (
              <section className="grid gap-3 md:grid-cols-4">
                <MetricCard
                  label={isScoped ? "Meters (Scope)" : "Meters Drilled"}
                  value={formatNumber(totals.meters)}
                  change={moneyVisible ? `${totals.margin.toFixed(1)}% margin` : undefined}
                />
              </section>
            ) : null}

            <AccessGate permission="projects:manage">
              <section className="flex justify-end">
                <Link
                  href="/projects/setup"
                  className="rounded-lg border border-brand-300 bg-brand-50 px-3 py-2 text-sm font-semibold text-brand-800 hover:bg-brand-100"
                >
                  Create project
                </Link>
              </section>
            </AccessGate>

            {density === "simple" ? (
              <section aria-label="Projects" data-testid="project-cards" className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {loading ? <p className="text-sm text-ink-600">Loading projects...</p> : null}
                {!loading && projectPerformanceRows.length === 0 ? <p className="text-sm text-ink-600">No projects yet.</p> : null}
                {!loading
                  ? projectPerformanceRows.map((row, index) => {
                      const lastPlod = formatPlodDate(lastPlodByProject.get(row.project.id));
                      return (
                        <article key={row.project.id} className="flex flex-col gap-3 rounded-card bg-white p-5 shadow-card">
                          <div className="flex items-start justify-between gap-3">
                            <div className="min-w-0">
                              <Link href={`/projects/${row.project.id}`} className="block truncate text-lg font-semibold text-clear-text">
                                {row.project.name}
                              </Link>
                              <p className="truncate text-sm text-clear-muted">{row.project.client?.name || "-"}</p>
                            </div>
                            <Badge tone={row.project.status === "ACTIVE" ? "green" : "slate"}>{formatStatus(row.project.status)}</Badge>
                          </div>
                          <dl className="grid grid-cols-3 gap-2 text-sm">
                            <div>
                              <dt className="text-xs text-clear-muted">Rig</dt>
                              <dd className="font-medium text-clear-text">{row.project.assignedRig?.rigCode || "-"}</dd>
                            </div>
                            <div>
                              <dt className="text-xs text-clear-muted">Last plod</dt>
                              <dd className="font-medium text-clear-text">{lastPlod || "None yet"}</dd>
                            </div>
                            <div>
                              <dt className="text-xs text-clear-muted">Metres</dt>
                              <dd className="font-medium tabular-nums text-clear-text">{formatNumber(row.meters)}</dd>
                            </div>
                          </dl>
                          {moneyVisible ? (
                            <p className="text-sm text-clear-muted">
                              Profit <span className={row.profit >= 0 ? "font-semibold text-[#248a3d]" : "font-semibold text-[#d70015]"}>{formatCurrency(row.profit)}</span>
                            </p>
                          ) : null}
                          {canLogPlod && row.project.status !== "COMPLETED" ? (
                            <Link
                              href={`/plod?projectId=${encodeURIComponent(row.project.id)}`}
                              className={index === 0 ? "cl-btn" : "cl-btn grey"}
                              style={{ width: "100%" }}
                            >
                              Log today&apos;s plod
                            </Link>
                          ) : null}
                        </article>
                      );
                    })
                  : null}
              </section>
            ) : (
            <Card title="Project Register">
              {loading ? (
                <p className="text-sm text-ink-600">Loading projects...</p>
              ) : (
                <DataTable
                  columns={[
                    "Project",
                    "Client",
                    "Status",
                    "Assigned Rig",
                    ...(moneyVisible ? ["Revenue", "Cost", "Profit"] : ["Last plod"]),
                    "Meters",
                    "Actions"
                  ]}
                  rows={projectPerformanceRows.map((row) => [
                    <Link
                      key={row.project.id}
                      href={`/projects/${row.project.id}`}
                      className="text-clear-text underline-offset-2 hover:underline"
                    >
                      {row.project.name}
                    </Link>,
                    row.project.client?.name || "-",
                    row.project.status,
                    row.project.assignedRig?.rigCode || "-",
                    ...(moneyVisible
                      ? [
                          formatCurrency(row.revenue),
                          formatCurrency(row.cost),
                          <span
                            key={`profit-${row.project.id}`}
                            className={row.profit >= 0 ? "text-[#248a3d]" : "text-[#d70015]"}
                          >
                            {formatCurrency(row.profit)}
                          </span>
                        ]
                      : [formatPlodDate(lastPlodByProject.get(row.project.id)) || "None yet"]),
                    formatNumber(row.meters),
                    <div key={`actions-${row.project.id}`} className="flex flex-wrap gap-2">
                      <Link
                        href={`/projects/${row.project.id}`}
                        className="gf-btn-secondary px-3 py-1 text-xs"
                      >
                        View
                      </Link>
                      <AccessGate permission="projects:manage">
                        <Link
                          href={`/projects/setup?editProjectId=${row.project.id}`}
                          className="gf-btn-secondary px-3 py-1 text-xs"
                        >
                          Edit
                        </Link>
                      </AccessGate>
                      <AccessGate permission="projects:manage">
                        <button
                          type="button"
                          className="rounded-full px-3 py-1 text-xs font-medium text-[#d70015] hover:bg-[#ff3b30]/10"
                          onClick={() => void deleteProject(row.project.id)}
                        >
                          Delete
                        </button>
                      </AccessGate>
                    </div>
                  ])}
                />
              )}
            </Card>
            )}
          </>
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

function formatDateValue(value: string | null) {
  if (!value) {
    return "-";
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    return value;
  }
  return parsed.toISOString().slice(0, 10);
}

function formatStatus(value: string) {
  return value
    .toLowerCase()
    .split("_")
    .map((part) => (part ? part[0].toUpperCase() + part.slice(1) : part))
    .join(" ");
}
