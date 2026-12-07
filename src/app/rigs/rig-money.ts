import { formatCurrency } from "@/lib/utils";

function isMoneyNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Locked /rigs profile cards: omit money for roles without finance:view.
 *  After a successful profit summary, a missing rig is $0. Hidden only when the call failed or was blocked. */
export function rigProfileMoneyRows({
  canEverSeeMoney,
  profitSummaryOk,
  revenue,
  expenses
}: {
  canEverSeeMoney: boolean;
  profitSummaryOk?: boolean;
  revenue?: unknown;
  expenses?: unknown;
}): [string, string][] {
  if (!canEverSeeMoney) return [];

  const resolve = (value: unknown) => (isMoneyNumber(value) ? value : profitSummaryOk ? 0 : undefined);
  const moneyText = (value: number | undefined) => (isMoneyNumber(value) ? formatCurrency(value) : "Hidden");
  const revenueAmount = resolve(revenue);
  const expenseAmount = resolve(expenses);
  const profitability =
    isMoneyNumber(revenueAmount) && isMoneyNumber(expenseAmount) ? revenueAmount - expenseAmount : undefined;
  return [
    ["Revenue", moneyText(revenueAmount)],
    ["Expenses", moneyText(expenseAmount)],
    ["Profitability", moneyText(profitability)]
  ];
}
