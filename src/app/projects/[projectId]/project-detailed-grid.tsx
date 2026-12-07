"use client";

// Scout F-RA8: the Detailed project overview as the approved mockup draws it (round1 after/project-detailed-desktop.png):
// a KPI row, Metres per week, Budget ring, Expenses by category, Recent drilling reports and Holes.
// `money` is the SERVER's decision (finance:view AND costs ON). Without it there is no money fetch, and no money card or KPI is drawn.
import Link from "next/link";
import { useEffect, useState } from "react";

import { CLEAR_CATEGORY_COLOURS, ClearAreaChart, ClearDonut, ClearHBar } from "@/components/clear/clear-charts";
import { budgetStatusLine } from "@/lib/project-overview";
import type { ProjectBudgetHealth } from "@/lib/project-budget-health";
import { formatCurrency, formatNumber } from "@/lib/utils";

interface Summary {
  budgetHealth?: ProjectBudgetHealth;
  totals: { income: number; expenses: number; netCashFlow: number };
  expenseByCategory?: Array<{ category: string; total: number; percentOfExpenses: number }>;
}

type ReportRow = { date: string; hole: string; metres: string; hours: string; status: string; tone: string };

export function ProjectDetailedGrid({
  projectId,
  money,
  rateLabel,
  metres,
  hours,
  reportCount,
  week,
  recent,
  holes,
  rigs,
  reportsHref
}: {
  projectId: string;
  money: boolean;
  rateLabel: string | null;
  metres: number;
  hours: number;
  reportCount: number;
  week: { labels: string[]; values: number[] };
  recent: ReportRow[];
  holes: Array<{ hole: string; depth: number; percent: number }>;
  rigs: string[];
  reportsHref: string;
}) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!money) return;
    let active = true;
    fetch(`/api/spending/summary?projectId=${encodeURIComponent(projectId)}&includeBudgetHealth=1`, { cache: "no-store" })
      .then((response) => (response.ok ? (response.json() as Promise<Summary>) : Promise.reject(new Error("unavailable"))))
      .then((payload) => active && setSummary(payload))
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
    };
  }, [money, projectId]);

  const loading = failed ? "Unavailable" : "Loading...";
  const profit = summary?.totals.netCashFlow ?? 0;
  const revenue = summary?.totals.income ?? 0;
  const margin = summary && revenue > 0 ? (profit / revenue) * 100 : null;

  const kpis: Array<{ label: string; value: string; pill?: { text: string; tone: string } }> = money
    ? [
        { label: "Metres drilled", value: `${formatNumber(metres)} m` },
        { label: "Contract rate", value: rateLabel ?? "-" },
        { label: "Revenue", value: summary ? formatCurrency(revenue) : loading },
        { label: "Expenses", value: summary ? formatCurrency(summary.totals.expenses) : loading },
        {
          label: "Profit",
          value: summary ? formatCurrency(profit) : loading,
          pill: margin !== null ? { text: `${margin.toFixed(1)}%`, tone: margin >= 0 ? "green" : "red" } : undefined
        }
      ]
    : [
        { label: "Metres drilled", value: `${formatNumber(metres)} m` },
        { label: "Drilling hours", value: hours.toFixed(1) },
        { label: "Approved reports", value: formatNumber(reportCount) }
      ];

  return (
    <div className="grid gap-[18px]" data-testid="project-detailed-grid">
      <div className={`grid gap-[18px] ${money ? "grid-cols-5" : "grid-cols-3"}`}>
        {kpis.map((kpi) => (
          <div key={kpi.label} className="cl-card p-4 md:p-6">
            <p className="cl-cap">{kpi.label}</p>
            <p className="cl-num mt-1 text-[26px] font-semibold leading-tight">{kpi.value}</p>
            {kpi.pill ? <span className={`cl-pill mt-1 ${kpi.pill.tone}`}>{kpi.pill.text}</span> : null}
          </div>
        ))}
      </div>

      <div className={`grid gap-[18px] ${money ? "grid-cols-[1.5fr_1fr_1fr]" : "grid-cols-1"}`}>
        <section className="cl-card p-4 md:p-6">
          <h2 className="cl-h-title">Metres per week</h2>
          <p className="cl-sub mb-3">Approved drilling only</p>
          <ClearAreaChart values={week.values} height={170} label="Approved metres per week" emptyText="No approved drilling yet" />
          {week.labels.length ? (
            <div className="cl-sub mt-2 flex justify-between text-[13px]">
              {week.labels.map((label, index) => (
                <span key={`${label}-${index}`}>{label}</span>
              ))}
            </div>
          ) : null}
        </section>
        {money ? <BudgetCard summary={summary} failed={failed} /> : null}
        {money ? (
          <section className="cl-card p-4 md:p-6">
            <h2 className="cl-h-title">Expenses</h2>
            <p className="cl-sub">By category</p>
            {!summary ? (
              <p className="cl-sub mt-4">{loading}</p>
            ) : summary.expenseByCategory?.length ? (
              summary.expenseByCategory
                .slice(0, 5)
                .map((row, index) => (
                  <ClearHBar
                    key={row.category}
                    label={row.category}
                    value={row.total}
                    percent={row.percentOfExpenses}
                    colour={CLEAR_CATEGORY_COLOURS[index % CLEAR_CATEGORY_COLOURS.length]}
                  />
                ))
            ) : (
              <p className="cl-sub mt-4">No expenses recorded yet</p>
            )}
          </section>
        ) : null}
      </div>

      <div className="grid grid-cols-[1.5fr_1fr] gap-[18px]">
        <section className="cl-card p-4 md:p-6">
          <div className="flex items-center justify-between">
            <h2 className="cl-h-title">Recent drilling reports</h2>
            <Link href={reportsHref} className="cl-btn text">
              See all
            </Link>
          </div>
          {recent.length ? (
            <table className="mt-2 w-full text-[15px]">
              <thead>
                <tr className="cl-cap text-left">
                  <th className="py-2 font-medium">Date</th>
                  <th className="py-2 font-medium">Hole</th>
                  <th className="py-2 text-right font-medium">Metres</th>
                  <th className="py-2 text-right font-medium">Hours</th>
                  <th className="py-2 text-right font-medium">Status</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((row, index) => (
                  <tr key={`${row.date}-${row.hole}-${index}`} className="border-t border-clear-hairline/60">
                    <td className="py-3">{row.date}</td>
                    <td className="py-3">{row.hole}</td>
                    <td className="cl-num py-3 text-right">{row.metres}</td>
                    <td className="cl-num py-3 text-right">{row.hours}</td>
                    <td className="py-3 text-right">
                      <span className={`cl-pill ${row.tone}`}>{row.status}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="cl-sub mt-4">No drilling reports yet</p>
          )}
        </section>
        <section className="cl-card p-4 md:p-6">
          <h2 className="cl-h-title">Holes</h2>
          <p className="cl-sub">Deepest point reached</p>
          {holes.length ? (
            holes.map((hole) => (
              <div key={hole.hole} className="my-3">
                <div className="mb-1.5 flex justify-between text-[15px]">
                  <span>{hole.hole}</span>
                  <span className="cl-num font-semibold">{formatNumber(hole.depth)} m</span>
                </div>
                <div className="h-2.5 rounded-full bg-[#ededf0]">
                  <div className="h-2.5 rounded-full bg-[#0071E3]" style={{ width: `${Math.max(0, Math.min(100, hole.percent))}%` }} />
                </div>
              </div>
            ))
          ) : (
            <p className="cl-sub mt-4">No holes logged yet</p>
          )}
          {rigs.length ? (
            <div className="mt-4 flex flex-wrap gap-2">
              <span className="cl-pill">
                {rigs.length === 1 ? "Rig" : "Rigs"}: {rigs.join(" · ")}
              </span>
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}

function BudgetCard({ summary, failed }: { summary: Summary | null; failed: boolean }) {
  const health = summary?.budgetHealth;
  const status = budgetStatusLine(health);
  const used = health?.budgetUsed;
  return (
    <section className="cl-card p-4 md:p-6">
      <div className="flex items-center justify-between gap-2">
        <h2 className="cl-h-title">Budget</h2>
        {status ? <span className={`cl-pill ${status.tone === "slate" ? "" : status.tone}`}>{status.label}</span> : null}
      </div>
      {!summary ? (
        <p className="cl-sub mt-4">{failed ? "Unavailable" : "Loading..."}</p>
      ) : health?.plan && typeof used === "number" ? (
        <div className="mt-3 flex items-center gap-4">
          <div className="relative">
            <ClearDonut parts={[{ share: Math.min(100, used * 100), colour: used > 1 ? "#FF3B30" : "#0071E3" }]} size={120} label="Budget used" />
            <span className="cl-num absolute inset-0 flex items-center justify-center text-[17px] font-semibold">{Math.round(used * 100)}%</span>
          </div>
          <div>
            <p className="text-[17px] font-semibold">{Math.round(used * 100)}% used</p>
            <p className="cl-sub">
              {formatCurrency(health.actual)} of {formatCurrency(health.plan.amount)}
            </p>
          </div>
        </div>
      ) : null}
      {summary ? <p className="cl-sub mt-3">{status?.text ?? "No budget set for this project."}</p> : null}
    </section>
  );
}
