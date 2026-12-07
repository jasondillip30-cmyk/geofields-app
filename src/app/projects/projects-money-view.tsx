import type { ReactNode } from "react";

import type { StatStripItem } from "@/components/ui/stat-strip";
import { formatCurrency, formatNumber, formatStripCurrency } from "@/lib/utils";

export type ProjectMoneyTotals = { revenue: number; cost: number; profit: number; meters: number; margin: number };

type ProjectStripVisibility = {
  moneyVisible: boolean;
  density: "simple" | "detailed";
};

export function projectStripItems({
  moneyVisible,
  density,
  isScoped,
  totals,
  unassignedCost,
  projectCount,
  activeProjectCount,
  assignedRigCount,
}: ProjectStripVisibility & {
  isScoped: boolean;
  totals: ProjectMoneyTotals;
  unassignedCost?: number | null;
  projectCount: number;
  activeProjectCount: number;
  assignedRigCount: number;
}): StatStripItem[] {
  const suffix = isScoped ? " (Scope)" : "";
  const showMoney = moneyVisible && density === "detailed";
  const items: StatStripItem[] = [
    { label: `Projects${suffix}`, value: String(projectCount), note: `${activeProjectCount} active` },
    { label: "Assigned rigs", value: String(assignedRigCount) },
  ];

  if (showMoney) {
    items.push(
      { label: `Revenue${suffix}`, ...formatStripCurrency(totals.revenue) },
      { label: `Costs${suffix}`, ...formatStripCurrency(totals.cost) },
      {
        label: `Profit${suffix}`,
        ...formatStripCurrency(totals.profit),
        tone: totals.profit < 0 ? "danger" : undefined,
        chip: `${totals.margin.toFixed(1)}% margin`,
      },
    );
  }
  if (!moneyVisible || density === "detailed") {
    items.push({
      label: isScoped ? "Metres (scope)" : "Metres drilled",
      value: formatNumber(totals.meters),
    });
  }
  if (showMoney && typeof unassignedCost === "number") {
    items.push({
      label: "Unassigned",
      ...formatStripCurrency(unassignedCost),
      note: "not linked to a project",
    });
  }

  return items;
}

export function ProjectCostsNote({ moneyVisible, density }: ProjectStripVisibility) {
  return moneyVisible && density === "detailed" ? (
    <p className="text-[13px] text-clear-muted">
      Costs cover only spend linked to these projects. Stock and unlinked spend show under Expenses.
    </p>
  ) : null;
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
