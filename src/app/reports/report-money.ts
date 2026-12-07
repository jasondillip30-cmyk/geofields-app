import type { StatStripItem } from "@/components/ui/stat-strip";
import { formatCurrency, formatStripCurrency } from "@/lib/utils";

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
  const moneyValue = (amount: unknown) => {
    if (!showTotals) return { value: "-" };
    return isReportMoneyNumber(amount) ? formatStripCurrency(amount) : { value: HIDDEN };
  };

  return [
    {
      label: "Revenue",
      ...moneyValue(totalRevenue),
      tone: showTotals && isReportMoneyNumber(totalRevenue) ? "good" : undefined,
    },
    {
      label: "Expenses",
      ...moneyValue(totalExpenses),
      tone: showTotals && isReportMoneyNumber(totalExpenses) ? "warn" : undefined,
    },
    {
      label: "Gross profit",
      ...moneyValue(grossProfit),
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
