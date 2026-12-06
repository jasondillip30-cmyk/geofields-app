// /projects money (Sentinel N1 should-fix 1, Redesign A section 7). The ONLY place the projects list renders revenue, cost, profit or margin.
// `moneyVisible` is pageMoneyVisible(role, costsVisible): finance:view AND the cost toggle. When it is false every money element is ABSENT
// (no card, no margin line, no column, no $0 placeholder), so Field, Staff and Mechanic never see a money-shaped figure.
import type { ReactNode } from "react";

import { MetricCard } from "@/components/ui/card";
import { formatCurrency, formatNumber } from "@/lib/utils";

export type ProjectMoneyTotals = { revenue: number; cost: number; profit: number; meters: number; margin: number };

export function ProjectMoneyMetricCards({
  moneyVisible,
  density,
  isScoped,
  totals,
  unassignedCost = null
}: {
  moneyVisible: boolean;
  density: "simple" | "detailed";
  isScoped: boolean;
  totals: ProjectMoneyTotals;
  unassignedCost?: number | null;
}) {
  return (
    <>
      {moneyVisible && density === "detailed" ? (
        <>
        <section className="grid gap-3 md:grid-cols-4">
          <MetricCard label={isScoped ? "Revenue (Scope)" : "Project Revenue"} value={formatCurrency(totals.revenue)} tone="good" />
          <MetricCard label={isScoped ? "Costs (Scope)" : "Project Costs"} value={formatCurrency(totals.cost)} tone="warn" />
          <MetricCard
            label={isScoped ? "Profit (Scope)" : "Project Profit"}
            value={formatCurrency(totals.profit)}
            tone={totals.profit >= 0 ? "good" : "danger"}
          />
          {typeof unassignedCost === "number" ? (
            <MetricCard label="Unassigned" value={formatCurrency(unassignedCost)} tone="warn" />
          ) : null}
        </section>
        <p className="mt-2 text-sm text-clear-muted">
          Project Costs include only spend linked to the projects listed here. Stock replenishment and unlinked spend are left out — they still appear in Expenses on Overview.
        </p>
        </>
      ) : null}
      {!moneyVisible || density === "detailed" ? (
        <section className="grid gap-3 md:grid-cols-4">
          <MetricCard
            label={isScoped ? "Metres (scope)" : "Metres drilled"}
            value={formatNumber(totals.meters)}
            change={moneyVisible ? `${totals.margin.toFixed(1)}% margin` : undefined}
          />
        </section>
      ) : null}
    </>
  );
}

/** Card view: the profit line, or nothing. */
export function ProjectCardProfit({ moneyVisible, profit }: { moneyVisible: boolean; profit: number }) {
  if (!moneyVisible) return null;
  return (
    <p className="text-sm text-clear-muted">
      Profit <span className={profit >= 0 ? "font-semibold text-[#248a3d]" : "font-semibold text-[#d70015]"}>{formatCurrency(profit)}</span>
    </p>
  );
}

/** Register table: the money columns, or "Last plod" in their place. */
export function projectRegisterMoneyColumns(moneyVisible: boolean): string[] {
  return moneyVisible ? ["Revenue", "Cost", "Profit"] : ["Last plod"];
}

/** Register table: cells matching projectRegisterMoneyColumns. `lastPlod` is the formatted date (or null). */
export function projectRegisterMoneyCells(
  row: { project: { id: string }; revenue: number; cost: number; profit: number },
  moneyVisible: boolean,
  lastPlod: string | null | undefined
): ReactNode[] {
  if (!moneyVisible) return [lastPlod || "None yet"];
  return [
    formatCurrency(row.revenue),
    formatCurrency(row.cost),
    <span key={`profit-${row.project.id}`} className={row.profit >= 0 ? "text-[#248a3d]" : "text-[#d70015]"}>
      {formatCurrency(row.profit)}
    </span>
  ];
}
