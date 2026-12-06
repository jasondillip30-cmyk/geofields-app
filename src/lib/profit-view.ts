// Redesign A slice 1 section 5: the Profit page. Pure helpers, no React.
// Simple (every phone, and laptops set to Simple) shows Profit as the hero, then Revenue and Expenses, then a plain category list instead of the flow chart.

export type CategoryCost = { category: string; totalCost: number; percentOfTotalExpenses: number };
export type CategoryRow = { category: string; totalCost: number; share: number };

/** Biggest expense category first; categories with no cost are dropped. `share` is 0..100, from the payload's percent when present, else computed. */
export function categoryRows(entries: CategoryCost[]): CategoryRow[] {
  const positive = entries.filter((entry) => entry.totalCost > 0);
  const total = positive.reduce((sum, entry) => sum + entry.totalCost, 0);
  return positive
    .map((entry) => ({
      category: entry.category,
      totalCost: entry.totalCost,
      share: Number.isFinite(entry.percentOfTotalExpenses) && entry.percentOfTotalExpenses > 0 ? entry.percentOfTotalExpenses : total > 0 ? (entry.totalCost / total) * 100 : 0
    }))
    .sort((a, b) => b.totalCost - a.totalCost || a.category.localeCompare(b.category));
}

// ---- Redesign A rework (the approved mockups): pure helpers for the Profit page. ----

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Margin in percent (profit / revenue); null when there is no revenue, so no made-up 0% is shown. */
export function marginPercent(totals: { totalRevenue: number; totalProfit: number }): number | null {
  return totals.totalRevenue > 0 ? (totals.totalProfit / totals.totalRevenue) * 100 : null;
}

export type TrendPoint = { bucketStart: string; label: string; revenue: number; expenses: number; profit: number };
export type SeriesPoint = { key: string; label: string; revenue: number; expenses: number; profit: number; cumulative: number };

/**
 * The trend the API returns (day or month buckets), regrouped by month or by week (Monday start), oldest first, with the running profit total
 * the "Profit by month" line draws. Weeks need day buckets; from month buckets the week view is empty.
 */
export function profitSeries(points: TrendPoint[], source: "day" | "month", by: "month" | "week"): SeriesPoint[] {
  if (by === "week" && source !== "day") return [];
  const buckets = new Map<string, SeriesPoint>();
  for (const point of points) {
    const start = new Date(`${point.bucketStart.length === 7 ? `${point.bucketStart}-01` : point.bucketStart.slice(0, 10)}T00:00:00Z`);
    if (Number.isNaN(start.getTime())) continue;
    let key: string;
    let label: string;
    if (by === "month") {
      key = start.toISOString().slice(0, 7);
      label = MONTHS[start.getUTCMonth()];
    } else {
      const monday = new Date(start);
      monday.setUTCDate(start.getUTCDate() - ((start.getUTCDay() + 6) % 7));
      key = monday.toISOString().slice(0, 10);
      label = `${monday.getUTCDate()} ${MONTHS[monday.getUTCMonth()]}`;
    }
    const entry = buckets.get(key) ?? { key, label, revenue: 0, expenses: 0, profit: 0, cumulative: 0 };
    entry.revenue += point.revenue;
    entry.expenses += point.expenses;
    entry.profit += point.profit;
    buckets.set(key, entry);
  }
  let running = 0;
  return [...buckets.values()]
    .sort((a, b) => a.key.localeCompare(b.key))
    .map((entry) => {
      running += entry.profit;
      return { ...entry, cumulative: running };
    });
}

export type ExpenseRowLike = {
  expenseId: string;
  date: string | null;
  amount: number;
  accountingCategoryLabel?: string | null;
  purposeLabel?: string | null;
  linkedProjectId?: string | null;
};

/** The biggest expense lines of one project ("Category · Purpose", "28 Nov 2026", amount), largest first. */
export function largestExpenseLines(rows: ExpenseRowLike[], projectId: string, limit = 4) {
  return rows
    .filter((row) => row.amount > 0 && (!row.linkedProjectId || row.linkedProjectId === projectId))
    .sort((a, b) => b.amount - a.amount)
    .slice(0, limit)
    .map((row) => {
      const category = row.accountingCategoryLabel?.trim() || "Expense";
      const purpose = row.purposeLabel?.trim();
      const parsed = row.date ? new Date(row.date) : null;
      const date = parsed && !Number.isNaN(parsed.getTime()) ? `${parsed.getUTCDate()} ${MONTHS[parsed.getUTCMonth()]} ${parsed.getUTCFullYear()}` : "";
      return { id: row.expenseId, label: purpose && purpose.toLowerCase() !== category.toLowerCase() ? `${category} · ${purpose}` : category, date, amount: row.amount };
    });
}

/** Budget health: used / left and the bar (0..100). Green under 80% used, amber to 100%, red over budget. */
export function budgetHealth(totals: { totalBudget: number; recognizedSpend: number }) {
  const budget = Math.max(0, totals.totalBudget);
  const used = Math.max(0, totals.recognizedSpend);
  const ratio = budget > 0 ? used / budget : 0;
  return {
    budget,
    used,
    left: budget - used,
    percent: Math.min(100, Math.round(ratio * 10000) / 100),
    tone: (ratio > 1 ? "red" : ratio >= 0.8 ? "amber" : "green") as "green" | "amber" | "red"
  };
}

/** Revenue per metre drilled; null without metres. */
export function revenuePerMetre(revenue: number, metres: number): number | null {
  return metres > 0 ? revenue / metres : null;
}
