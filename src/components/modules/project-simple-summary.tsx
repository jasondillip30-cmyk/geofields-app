"use client";

import { useEffect, useState } from "react";

import { Badge } from "@/components/ui/badge";
import { budgetStatusLine } from "@/lib/project-overview";
import type { ProjectBudgetHealth } from "@/lib/project-budget-health";
import { formatCurrency } from "@/lib/utils";

interface Summary {
  budgetHealth?: ProjectBudgetHealth;
  totals: { income: number; expenses: number; netCashFlow: number };
}

/**
 * Simple project overview: the Profit card (Profit hero, then Revenue and Expenses) and the budget check as one status line.
 * The server mounts this ONLY when money is visible for the viewer (finance:view AND costs ON); it fetches the same summary the Detailed card uses.
 * Until the figures arrive it shows a neutral loading line, never a $0.
 */
export function ProjectSimpleSummary({ projectId }: { projectId: string }) {
  const [summary, setSummary] = useState<Summary | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let active = true;
    fetch(`/api/spending/summary?projectId=${encodeURIComponent(projectId)}&includeBudgetHealth=1`, { cache: "no-store" })
      .then((response) => (response.ok ? (response.json() as Promise<Summary>) : Promise.reject(new Error("unavailable"))))
      .then((payload) => active && setSummary(payload))
      .catch(() => active && setFailed(true));
    return () => {
      active = false;
    };
  }, [projectId]);

  if (failed) return <section className="rounded-card bg-white p-5 shadow-card text-sm text-clear-muted">Profit is unavailable right now.</section>;
  if (!summary) return <section className="rounded-card bg-white p-5 shadow-card text-sm text-clear-muted">Loading profit...</section>;

  const status = budgetStatusLine(summary.budgetHealth);
  const profit = summary.totals.netCashFlow;
  return (
    <section aria-label="Profit" data-testid="simple-profit-card" className="rounded-card bg-white p-5 shadow-card">
      <p className="text-sm font-medium text-clear-muted">Profit</p>
      <p className={`mt-1 text-4xl font-semibold tabular-nums tracking-tight ${profit >= 0 ? "text-clear-text" : "text-[#d70015]"}`}>{formatCurrency(profit)}</p>
      <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
        <div>
          <dt className="text-clear-muted">Revenue</dt>
          <dd className="font-semibold tabular-nums text-clear-text">{formatCurrency(summary.totals.income)}</dd>
        </div>
        <div>
          <dt className="text-clear-muted">Expenses</dt>
          <dd className="font-semibold tabular-nums text-clear-text">{formatCurrency(summary.totals.expenses)}</dd>
        </div>
      </dl>
      {status ? (
        <p className="mt-4 flex flex-wrap items-center gap-2 border-t border-clear-hairline/60 pt-3 text-sm text-clear-text" data-testid="budget-status-line">
          <span className="font-medium">Budget check</span>
          <Badge tone={status.tone}>{status.label}</Badge>
          <span className="text-clear-muted">{status.text}</span>
        </p>
      ) : null}
    </section>
  );
}
