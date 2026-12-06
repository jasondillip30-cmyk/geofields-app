"use client";

// Redesign A rework: the Profit page as the approved mockups draw it (team redesign/round1/after/profit-simple-desktop.png,
// profit-detailed-desktop.png, profit-phone.png; build.py profit_*). Simple: Revenue, Expenses and a dark Profit card, then "Where the money went".
// Detailed: the same cards, then profit by month, expenses by category, revenue vs expenses, largest expense lines and budget health (no flow chart).
// Phones always get the phone layout. Money comes only from the finance-guarded routes (/api/profit/summary, /api/budgets/summary) and the page is
// guarded on the server (page.tsx) as well as here.
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";

import { ClearAreaChart, ClearBarsChart, ClearDonut, ClearHBar, CLEAR_CATEGORY_COLOURS } from "@/components/clear/clear-charts";
import { ClearPageHeader } from "@/components/clear/page-header";
import { AccessGate } from "@/components/layout/access-gate";
import { useAnalyticsFilters } from "@/components/layout/analytics-filters-provider";
import { useRole } from "@/components/layout/role-provider";
import { useViewDensity } from "@/components/layout/view-density-provider";
import { budgetHealth, categoryRows, largestExpenseLines, marginPercent, profitSeries, revenuePerMetre, type ExpenseRowLike, type TrendPoint } from "@/lib/profit-view";
import { formatLocalDay, formatPlodDate } from "@/lib/projects-list";
import { projectOperationsLabel } from "@/lib/project-operations-label";
import { formatCurrency, formatNumber } from "@/lib/utils";

interface SpendingProfitSummaryPayload {
  totals: { totalRevenue: number; totalExpenses: number; totalProfit: number };
  costBreakdownByCategory: Array<{ category: string; totalCost: number; percentOfTotalExpenses: number }>;
  trendGranularity: "day" | "month";
  profitTrend: TrendPoint[];
}

interface BudgetPayload {
  totals: { totalBudget: number; recognizedSpend: number; remainingBudget: number };
  classification?: { rows: ExpenseRowLike[] };
}

type ProjectInfo = { id: string; name: string; status: string; startDate: string | null; client?: { name: string } | null };

const emptySummary: SpendingProfitSummaryPayload = {
  totals: { totalRevenue: 0, totalExpenses: 0, totalProfit: 0 },
  costBreakdownByCategory: [],
  trendGranularity: "day",
  profitTrend: []
};

const marginTone = (margin: number | null) => (margin === null ? "" : margin >= 40 ? "green" : margin >= 15 ? "amber" : "red");

export function SpendingProfitPageClient() {
  const areaLabel = projectOperationsLabel(useRole().role);
  const { filters } = useAnalyticsFilters();
  const { density } = useViewDensity();
  const scopeProjectId = filters.projectId !== "all" ? filters.projectId : "";
  const [summary, setSummary] = useState<SpendingProfitSummaryPayload>(emptySummary);
  const [budget, setBudget] = useState<BudgetPayload | null>(null);
  const [project, setProject] = useState<ProjectInfo | null>(null);
  const [metres, setMetres] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [trendBy, setTrendBy] = useState<"month" | "week">("month");

  const load = useCallback(async () => {
    if (!scopeProjectId) {
      setSummary(emptySummary);
      setBudget(null);
      setProject(null);
      return;
    }
    setLoading(true);
    setLoadFailed(false);
    try {
      const search = new URLSearchParams({ projectId: scopeProjectId });
      if (filters.from) search.set("from", filters.from);
      if (filters.to) search.set("to", filters.to);
      const query = search.toString();
      const [summaryRes, budgetRes, projectsRes, reportsRes] = await Promise.all([
        fetch(`/api/profit/summary?${query}`, { cache: "no-store" }),
        fetch(`/api/budgets/summary?${query}`, { cache: "no-store" }),
        fetch(`/api/projects?projectId=${encodeURIComponent(scopeProjectId)}`, { cache: "no-store" }),
        fetch(`/api/drilling-reports?${query}`, { cache: "no-store" })
      ]);
      setLoadFailed(!summaryRes.ok);
      setSummary(summaryRes.ok ? (((await summaryRes.json()) as SpendingProfitSummaryPayload) ?? emptySummary) : emptySummary);
      setBudget(budgetRes.ok ? ((await budgetRes.json()) as BudgetPayload) : null);
      const projects = projectsRes.ok ? (((await projectsRes.json()) as { data?: ProjectInfo[] }).data ?? []) : [];
      setProject(projects.find((entry) => entry.id === scopeProjectId) ?? null);
      const reports = reportsRes.ok ? (((await reportsRes.json()) as { data?: Array<{ projectId?: string; approvalStatus?: string; totalMetersDrilled?: number }> }).data ?? []) : [];
      setMetres(
        reportsRes.ok
          ? reports.filter((r) => r.projectId === scopeProjectId && r.approvalStatus === "APPROVED").reduce((sum, r) => sum + Number(r.totalMetersDrilled || 0), 0)
          : null
      );
    } catch {
      setLoadFailed(true);
      setSummary(emptySummary);
      setBudget(null);
    } finally {
      setLoading(false);
    }
  }, [filters.from, filters.to, scopeProjectId]);

  useEffect(() => {
    void load();
  }, [load]);

  const totals = summary.totals;
  const margin = marginPercent(totals);
  const categories = useMemo(() => categoryRows(summary.costBreakdownByCategory), [summary.costBreakdownByCategory]);
  const expenseShare = totals.totalRevenue > 0 ? (totals.totalExpenses / totals.totalRevenue) * 100 : null;
  const series = useMemo(() => profitSeries(summary.profitTrend, summary.trendGranularity, trendBy), [summary.profitTrend, summary.trendGranularity, trendBy]);
  const monthly = useMemo(() => profitSeries(summary.profitTrend, summary.trendGranularity, "month").slice(-6), [summary.profitTrend, summary.trendGranularity]);
  const lines = useMemo(() => largestExpenseLines(budget?.classification?.rows ?? [], scopeProjectId), [budget, scopeProjectId]);
  const health = budget ? budgetHealth(budget.totals) : null;
  const rate = metres !== null ? revenuePerMetre(totals.totalRevenue, metres) : null;

  const range =
    filters.from || filters.to
      ? `${formatPlodDate(filters.from) ?? "Start"} – ${formatPlodDate(filters.to) ?? formatLocalDay(new Date())}`
      : project?.startDate
        ? `${formatPlodDate(project.startDate)} – ${formatLocalDay(new Date())}`
        : "All dates";
  const sub = [project?.name, project?.client?.name, range].filter(Boolean).join(" · ");
  const expensesHref = `/spending?${new URLSearchParams({ view: "transactions", projectId: scopeProjectId, ...(filters.from ? { from: filters.from } : {}), ...(filters.to ? { to: filters.to } : {}) }).toString()}`;
  const active = project?.status === "ACTIVE";

  return (
    <AccessGate denyBehavior="redirect"
      permission="finance:view"
      fallback={<p className="cl-card p-5 text-[15px]">Profit is for finance roles only.</p>}
    >
      {!scopeProjectId ? (
        <>
          <ClearPageHeader title="Profit" sub={areaLabel} />
          <div className="cl-card p-6">
            <p className="text-[15px] text-clear-muted">Profit is shown one project at a time.</p>
            <Link href="/projects" className="cl-btn mt-4">
              Choose a project
            </Link>
          </div>
        </>
      ) : loadFailed && !loading ? (
        <>
          <ClearPageHeader title="Profit" sub={project?.name ?? areaLabel} />
          <div className="cl-card p-6">
            <p className="text-[15px] text-clear-muted">Profit could not be loaded just now. Try again in a moment.</p>
            <button type="button" className="cl-btn grey mt-4" onClick={() => void load()}>
              Try again
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="hidden lg:block">
            <ClearPageHeader title="Profit" sub={loading && !project ? "Loading..." : sub} />
            <ProfitKpis revenue={totals.totalRevenue} expenses={totals.totalExpenses} profit={totals.totalProfit} margin={margin} />
            {density === "detailed" ? null : (
              <section data-testid="profit-simple" className="cl-card mt-[18px] flex gap-12 px-7 py-[26px]">
                <div className="min-w-0 flex-1">
                  <div className="cl-h-title">Where the money went</div>
                  <div className="cl-sub mb-1.5">Expenses by category</div>
                  {categories.length === 0 ? <p className="cl-sub mt-3">No expenses recorded for this project yet.</p> : null}
                  {categories.map((row, index) => (
                    <ClearHBar key={row.category} label={row.category} value={row.totalCost} percent={row.share} colour={CLEAR_CATEGORY_COLOURS[index % CLEAR_CATEGORY_COLOURS.length]} />
                  ))}
                </div>
                <div className="w-px bg-[#ededf0]" />
                <div className="flex w-[300px] flex-col justify-center gap-3.5">
                  <div className="cl-sub">
                    {expenseShare !== null ? `Expenses are ${expenseShare.toFixed(1)}% of revenue. ` : ""}Posted costs only; unposted commitments are not included.
                  </div>
                  <Link href={expensesHref} className="cl-btn" data-testid="see-all-expenses">
                    See all expenses
                  </Link>
                </div>
              </section>
            )}
            {density === "detailed" ? (
              <section data-testid="profit-detailed">
                <div className="mt-[18px] grid grid-cols-[2fr_1fr] gap-[18px]">
                  <div className="cl-card px-6 py-[22px]">
                    <div className="flex items-center justify-between">
                      <div className="cl-h-title">Profit by month</div>
                      <div className="cl-seg" role="radiogroup" aria-label="Group profit by">
                        {(["week", "month"] as const).map((by) => (
                          <button key={by} type="button" role="radio" aria-checked={trendBy === by} onClick={() => setTrendBy(by)} disabled={by === "week" && summary.trendGranularity !== "day"}>
                            {by === "week" ? "Week" : "Month"}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div className="mt-2">
                      <ClearAreaChart values={series.map((point) => point.cumulative)} />
                    </div>
                    <div className="flex justify-between px-1.5 text-xs text-clear-muted">
                      {axisLabels(series.map((point) => point.label)).map((label, i) => (
                        <span key={`${label}-${i}`}>{label}</span>
                      ))}
                    </div>
                  </div>
                  <div className="cl-card px-6 py-[22px]">
                    <div className="cl-h-title">Expenses by category</div>
                    {categories.length === 0 ? (
                      <p className="cl-sub mt-3">No expenses recorded yet.</p>
                    ) : (
                      <div className="mt-3 flex items-center gap-[18px]">
                        <ClearDonut parts={categories.map((row, i) => ({ share: row.share, colour: CLEAR_CATEGORY_COLOURS[i % CLEAR_CATEGORY_COLOURS.length] }))} />
                        <div className="space-y-2.5 text-[15px]">
                          {categories.map((row, i) => (
                            <div key={row.category} className="flex items-center gap-1.5">
                              <span className="cl-dot" style={{ background: CLEAR_CATEGORY_COLOURS[i % CLEAR_CATEGORY_COLOURS.length] }} /> {row.category}{" "}
                              <b className="cl-num">{formatCurrency(row.totalCost)}</b>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
                <div className="mt-[18px] grid grid-cols-3 gap-[18px]">
                  <div className="cl-card px-6 py-[22px]">
                    <div className="cl-h-title">Revenue vs expenses</div>
                    <div className="mt-2.5">
                      <ClearBarsChart a={monthly.map((p) => p.revenue)} b={monthly.map((p) => p.expenses)} labels={monthly.map((p) => p.label)} />
                    </div>
                    <div className="flex gap-4 text-[13px] text-clear-muted">
                      <span className="flex items-center gap-1.5">
                        <span className="cl-dot" style={{ background: "#0071E3" }} /> Revenue
                      </span>
                      <span className="flex items-center gap-1.5">
                        <span className="cl-dot" style={{ background: "#C7C7CC" }} /> Expenses
                      </span>
                    </div>
                  </div>
                  <div className="cl-card px-6 py-[22px]">
                    <div className="cl-h-title">Largest expense lines</div>
                    {lines.length === 0 ? <p className="cl-sub mt-3">No expense lines yet.</p> : null}
                    {lines.map((line) => (
                      <div key={line.id} className="mt-0.5 flex justify-between gap-3 border-t border-[#ededf0] py-[11px] text-[15px]">
                        <div className="min-w-0">
                          <div className="truncate">{line.label}</div>
                          <div className="cl-sub" style={{ fontSize: 13 }}>
                            {line.date}
                          </div>
                        </div>
                        <b className="cl-num">{formatCurrency(line.amount)}</b>
                      </div>
                    ))}
                  </div>
                  <div className="cl-card px-6 py-[22px]">
                    <div className="cl-h-title">Budget health</div>
                    {health && health.budget > 0 ? (
                      <>
                        <div className="cl-sub mb-3.5 mt-0.5">Budget {formatCurrency(health.budget)} · {range}</div>
                        <div className="h-3 rounded-full bg-[#ededf0]">
                          <div className="h-3 rounded-full" style={{ width: `${health.percent}%`, background: health.tone === "green" ? "#34C759" : health.tone === "amber" ? "#FF9F0A" : "#FF3B30" }} />
                        </div>
                        <div className="cl-num mt-2 flex justify-between">
                          <span>{formatCurrency(health.used)} used</span>
                          <span className="cl-sub">{health.left >= 0 ? `${formatCurrency(health.left)} left` : `${formatCurrency(-health.left)} over`}</span>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="cl-sub mb-3.5 mt-0.5">No budget set for this project</div>
                        <span className="cl-pill amber">Add a budget to check the whole job</span>
                      </>
                    )}
                    <div className="mt-5 flex gap-[18px]">
                      <div>
                        <div className="cl-cap">Metres</div>
                        <div className="cl-num text-2xl font-semibold">{metres === null ? "—" : formatNumber(metres)}</div>
                      </div>
                      <div>
                        <div className="cl-cap">Rate</div>
                        <div className="cl-num text-2xl font-semibold">{rate === null ? "—" : `${formatCurrency(Math.round(rate))}/m`}</div>
                      </div>
                    </div>
                  </div>
                </div>
              </section>
            ) : null}
          </div>

          <section data-testid="profit-phone" className="lg:hidden">
            <div className="cl-sub mt-2 flex items-center gap-1.5">
              {project?.name ?? "Project"}
              {project ? (
                <>
                  <span className="cl-dot ml-1" style={{ background: active ? "#34C759" : "#C7C7CC" }} /> {active ? "Active" : project.status.charAt(0) + project.status.slice(1).toLowerCase()}
                </>
              ) : null}
            </div>
            <h1 className="cl-h-large mb-3.5 mt-0.5">Profit</h1>
            <div className="cl-card p-[22px]" data-testid="profit-hero">
              <div className="cl-cap">Profit</div>
              <div className="cl-num my-1 text-[46px] font-semibold leading-tight tracking-[-0.03em]">{formatCurrency(totals.totalProfit)}</div>
              {margin !== null ? <span className={`cl-pill ${marginTone(margin)}`}>{margin.toFixed(1)}% margin</span> : null}
              <div className="mt-5 flex gap-3">
                <div className="flex-1">
                  <div className="cl-cap">Revenue</div>
                  <div className="cl-num text-[22px] font-semibold">{formatCurrency(totals.totalRevenue)}</div>
                </div>
                <div className="flex-1">
                  <div className="cl-cap">Expenses</div>
                  <div className="cl-num text-[22px] font-semibold">{formatCurrency(totals.totalExpenses)}</div>
                </div>
              </div>
            </div>
            <div className="cl-card mt-3.5 p-5">
              <div className="cl-h-title">Where the money went</div>
              {categories.length === 0 ? <p className="cl-sub mt-3">No expenses recorded for this project yet.</p> : null}
              {categories.map((row, index) => (
                <ClearHBar key={row.category} label={row.category} value={row.totalCost} percent={row.share} colour={CLEAR_CATEGORY_COLOURS[index % CLEAR_CATEGORY_COLOURS.length]} />
              ))}
              <div className="cl-sub mt-1.5" style={{ fontSize: 14 }}>
                Total expenses {formatCurrency(totals.totalExpenses)}
                {expenseShare !== null ? ` · ${expenseShare.toFixed(1)}% of revenue` : ""}
              </div>
            </div>
            <div className="mt-4">
              <Link href={expensesHref} className="cl-btn grey lg" style={{ fontSize: 16 }} data-testid="see-all-expenses">
                See all expenses
              </Link>
            </div>
          </section>
        </>
      )}
    </AccessGate>
  );
}

/** The three mockup cards: Revenue, Expenses, and Profit in the dark hero card with its margin pill. */
function ProfitKpis({ revenue, expenses, profit, margin }: { revenue: number; expenses: number; profit: number; margin: number | null }) {
  const card = (caption: string, value: number, hero = false, extra: React.ReactNode = null) => (
    <div className={`cl-card flex-1 px-6 py-[22px] ${hero ? "bg-[#1d1d1f] text-white" : ""}`}>
      <div className="cl-cap" style={hero ? { color: "#aaa" } : undefined}>
        {caption}
      </div>
      <div className="cl-num mt-1.5 text-4xl font-semibold tracking-[-0.03em]">{formatCurrency(value)}</div>
      {extra}
    </div>
  );
  return (
    <div className="flex gap-[18px]">
      {card("Revenue", revenue)}
      {card("Expenses", expenses)}
      {card("Profit", profit, true, margin !== null ? <div className="mt-1.5"><span className={`cl-pill ${marginTone(margin)}`}>{margin.toFixed(1)}% margin</span></div> : null)}
    </div>
  );
}

/** At most six evenly spaced axis labels (the mockup shows Feb, Apr, Jun, ...). */
function axisLabels(labels: string[]): string[] {
  if (labels.length <= 6) return labels;
  const step = Math.ceil(labels.length / 6);
  return labels.filter((_, i) => i % step === 0 || i === labels.length - 1);
}
