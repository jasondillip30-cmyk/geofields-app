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
