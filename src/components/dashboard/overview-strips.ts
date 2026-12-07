import { getScopedKpiHelper, getScopedKpiValue } from "@/components/layout/analytics-empty-state";
import type { StatStripItem } from "@/components/ui/stat-strip";
import { formatNumber, formatStripCurrency } from "@/lib/utils";

import type { DashboardFinancialKpis } from "./company-dashboard-helpers";
import type { DashboardSummary } from "./company-dashboard-types";

type OverviewStripContext = {
  snapshot: DashboardSummary["snapshot"] | undefined;
  hasScopeFilters: boolean;
  isFilteredEmpty: boolean;
  buildHref: (path: string, overrides?: Record<string, string | null | undefined>) => string;
};

export function overviewMoneyStripItems({
  snapshot,
  financialKpis,
  hasScopeFilters,
  isFilteredEmpty,
  buildHref
}: OverviewStripContext & { financialKpis: DashboardFinancialKpis }): StatStripItem[] {
  const { hidden, revenue, expenses, profit, margin } = financialKpis;
  const suffix = hasScopeFilters ? " (Scope)" : "";
  const note = getScopedKpiHelper(undefined, isFilteredEmpty);
  const moneyValue = (value: string, amount: number | undefined) => {
    if (hidden) return { value };
    if (!isFilteredEmpty && typeof amount === "number" && Number.isFinite(amount)) {
      return formatStripCurrency(amount);
    }
    return { value: getScopedKpiValue(value, isFilteredEmpty) };
  };
  const spendingHref = hidden ? undefined : buildHref("/spending");

  return [
    {
      label: "Metres drilled",
      value: getScopedKpiValue(formatNumber(snapshot?.totalMeters ?? 0), isFilteredEmpty),
      href: buildHref("/drilling-reports"),
      note
    },
    {
      label: `Revenue${suffix}`,
      ...moneyValue(revenue, snapshot?.totalRevenue),
      tone: hidden ? "neutral" : "good",
      href: spendingHref,
      note
    },
    {
      label: `Expenses${suffix}`,
      ...moneyValue(expenses, snapshot?.totalExpenses),
      tone: hidden ? "neutral" : "warn",
      href: spendingHref,
      note
    },
    {
      label: `Profit${suffix}`,
      ...moneyValue(profit, snapshot?.grossProfit),
      tone: hidden ? "neutral" : financialKpis.profitTone,
      href: hidden ? undefined : buildHref("/spending/profit"),
      note,
      hero: true,
      chip: !hidden && !isFilteredEmpty ? `${margin} margin` : undefined
    }
  ];
}

export function overviewOperationsStripItems({
  snapshot,
  breakdownRigCount,
  hasScopeFilters,
  isFilteredEmpty,
  buildHref
}: OverviewStripContext & { breakdownRigCount: number }): StatStripItem[] {
  const suffix = hasScopeFilters ? " (Scope)" : "";
  const value = (count: number | undefined) => getScopedKpiValue(String(count ?? 0), isFilteredEmpty);
  const note = getScopedKpiHelper(undefined, isFilteredEmpty);
  const hasBreakdowns = breakdownRigCount > 0;
  const pendingApprovals = snapshot?.pendingApprovals ?? 0;
  const approvedToday = snapshot?.approvedToday ?? 0;
  const approvalsHref = buildHref("/approvals", { workspace: "workshop" });

  return [
    {
      label: `Clients${suffix}`,
      value: value(snapshot?.totalClients),
      href: buildHref("/clients"),
      note
    },
    {
      label: `Projects${suffix}`,
      value: value(snapshot?.totalProjects),
      href: buildHref("/projects"),
      note
    },
    {
      label: `Rigs${suffix}`,
      value: value(snapshot?.totalRigs),
      href: buildHref("/rigs"),
      note
    },
    {
      label: "Active rigs",
      value: value(snapshot?.activeRigs),
      href: buildHref("/rigs", { status: "ACTIVE" }),
      tone: "good",
      note: getScopedKpiHelper(`${snapshot?.idleRigs ?? 0} idle`, isFilteredEmpty)
    },
    {
      label: "In maintenance",
      value: value(snapshot?.maintenanceRigs),
      href: buildHref("/rigs", { status: "MAINTENANCE" }),
      tone: "warn",
      note
    },
    {
      label: "Breakdowns",
      value: value(breakdownRigCount),
      href: buildHref("/rigs", { status: "BREAKDOWN" }),
      note: getScopedKpiHelper(hasBreakdowns ? "needs a fix" : undefined, isFilteredEmpty),
      noteTone: hasBreakdowns && !isFilteredEmpty ? "danger" : undefined
    },
    {
      label: "Pending approvals",
      value: value(pendingApprovals),
      href: approvalsHref,
      tone: pendingApprovals > 0 ? "warn" : "good",
      note
    },
    {
      label: "Approved today",
      value: value(approvedToday),
      href: approvalsHref,
      tone: approvedToday > 0 ? "good" : "neutral",
      note
    }
  ];
}
