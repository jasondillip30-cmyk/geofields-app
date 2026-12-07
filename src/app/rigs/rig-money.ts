import { formatCurrency } from "@/lib/utils";

function isMoneyNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Locked /rigs profile cards: omit money for roles without finance:view; never invent $0. */
export function rigProfileMoneyRows({
  canEverSeeMoney,
  revenue,
  expenses
}: {
  canEverSeeMoney: boolean;
  revenue?: unknown;
  expenses?: unknown;
}): [string, string][] {
  if (!canEverSeeMoney) return [];

  const moneyText = (value: unknown) => (isMoneyNumber(value) ? formatCurrency(value) : "Hidden");
  const profitability = isMoneyNumber(revenue) && isMoneyNumber(expenses) ? revenue - expenses : undefined;
  return [
    ["Revenue", moneyText(revenue)],
    ["Expenses", moneyText(expenses)],
    ["Profitability", moneyText(profitability)]
  ];
}
