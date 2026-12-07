import type { StatStripItem } from "@/components/ui/stat-strip";
import { formatCurrency } from "@/lib/utils";

const HIDDEN = "Hidden";

export interface ReportMoneyTotals {
  totalRevenue: unknown;
  totalExpenses: unknown;
  grossProfit: unknown;
  profitMarginPercent: unknown;
}

export function isReportMoneyNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function reportMoneyText(value: unknown): string {
  return isReportMoneyNumber(value) ? formatCurrency(value) : HIDDEN;
}

export function reportMarginText(value: unknown): string {
  return isReportMoneyNumber(value) ? `${value.toFixed(1)}%` : HIDDEN;
}

export function reportTotalsItems(totals: ReportMoneyTotals, showTotals: boolean): StatStripItem[] {
  const { totalRevenue, totalExpenses, grossProfit, profitMarginPercent } = totals;

  return [
    {
      label: "Revenue",
      value: showTotals ? reportMoneyText(totalRevenue) : "-",
      tone: showTotals && isReportMoneyNumber(totalRevenue) ? "good" : undefined,
    },
    {
      label: "Expenses",
      value: showTotals ? reportMoneyText(totalExpenses) : "-",
      tone: showTotals && isReportMoneyNumber(totalExpenses) ? "warn" : undefined,
    },
    {
      label: "Gross profit",
      value: showTotals ? reportMoneyText(grossProfit) : "-",
      tone: showTotals && isReportMoneyNumber(grossProfit) ? (grossProfit >= 0 ? "good" : "danger") : undefined,
    },
    {
      label: "Profit margin",
      value: showTotals ? reportMarginText(profitMarginPercent) : "-",
    },
  ];
}

export function reportProfitabilityRow(entry: {
  name: string;
  revenue: unknown;
  expenses: unknown;
  profit: unknown;
  marginPercent: unknown;
}): string[] {
  return [
    entry.name,
    reportMoneyText(entry.revenue),
    reportMoneyText(entry.expenses),
    reportMoneyText(entry.profit),
    reportMarginText(entry.marginPercent),
  ];
}
