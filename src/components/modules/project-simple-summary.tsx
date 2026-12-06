"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";

import { budgetStatusLine } from "@/lib/project-overview";
import type { ProjectBudgetHealth } from "@/lib/project-budget-health";
import { formatCurrency, formatNumber } from "@/lib/utils";

interface Summary {
  budgetHealth?: ProjectBudgetHealth;
  totals: { income: number; expenses: number; netCashFlow: number };
}

/**
 * Simple project overview with money (mockups round1 after/project-simple-desktop.png and project-phone.png):
 * the "Profit so far" card (profit, Revenue · Expenses · margin, Metres drilled and Contract rate tiles), the Budget check card, then the links.
 * The server mounts this ONLY when money is visible for the viewer (finance:view AND costs ON). Until the figures arrive it shows
 * a neutral loading line, never a $0.
 */
export function ProjectSimpleMoney({
  projectId,
  metres,
  rateLabel,
  setupHref,
  links
}: {
  projectId: string;
  metres: number;
  rateLabel: string;
  setupHref: string | null;
  links: ReactNode;
}) {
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

  const status = summary ? budgetStatusLine(summary.budgetHealth) : null;
  const profit = summary?.totals.netCashFlow ?? 0;
  const revenue = summary?.totals.income ?? 0;
  const margin = revenue > 0 ? (profit / revenue) * 100 : null;

  return (
    <div className="grid gap-[18px] lg:grid-cols-[1.6fr_1fr]">
      <section aria-label="Profit so far" data-testid="simple-profit-card" className="cl-card p-4 md:p-6">
        <p className="cl-cap">Profit so far</p>
        {failed ? (
          <p className="cl-sub mt-3">Profit is unavailable right now.</p>
        ) : !summary ? (
          <p className="cl-sub mt-3">Loading profit...</p>
        ) : (
          <>
            <p className={`cl-num mt-1 text-[40px] font-semibold leading-tight tracking-tight lg:text-[56px] ${profit >= 0 ? "text-clear-text" : "text-[#c4261c]"}`}>
              {formatCurrency(profit)}
            </p>
            <p className="cl-sub mt-1">
              Revenue {formatCurrency(revenue)} · Expenses {formatCurrency(summary.totals.expenses)}
              {margin !== null ? (
                <span className="hidden lg:inline">
                  {" · "}
                  <span className={margin >= 0 ? "font-semibold text-[#1f8a3b]" : "font-semibold text-[#c4261c]"}>{margin.toFixed(1)}% margin</span>
                </span>
              ) : null}
            </p>
          </>
        )}
        <div className="mt-5 grid grid-cols-2 gap-3">
          <div className="cl-tile">
            <p className="cl-cap"><span className="lg:hidden">Metres</span><span className="hidden lg:inline">Metres drilled</span></p>
            <p className="cl-num mt-0.5 text-[22px] font-semibold">{formatNumber(metres)} m</p>
          </div>
          <div className="cl-tile">
            <p className="cl-cap"><span className="lg:hidden">Rate</span><span className="hidden lg:inline">Contract rate</span></p>
            <p className="cl-num mt-0.5 text-[22px] font-semibold">{rateLabel}</p>
          </div>
        </div>
      </section>
      <div className="grid content-start gap-[18px]">
        {status ? (
          <section aria-label="Budget check" data-testid="budget-status-line" className="cl-card p-4 md:p-6">
            <div className="flex items-center justify-between gap-3">
              <h2 className="cl-h-title text-[17px] lg:text-[20px]">Budget check</h2>
              <span className={`cl-pill ${status.tone === "slate" ? "" : status.tone}`}>{status.label}</span>
            </div>
            <p className="cl-sub mt-1">{status.text}</p>
            {setupHref ? (
              <Link href={setupHref} className="cl-btn light mt-3 hidden lg:inline-flex">
                Review project setup
              </Link>
            ) : null}
          </section>
        ) : null}
        {links}
      </div>
    </div>
  );
}
