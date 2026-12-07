import { formatCurrency } from "@/lib/utils";

function isMoneyNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export function parseRigProfitPayload(ok: boolean, payload: unknown) {
  const revenueByRig = new Map<string, { id: string; name: string; revenue: number }>();
  const expensesByRig = new Map<string, { id: string; name: string; amount: number }>();
  if (!ok || !payload || typeof payload !== "object" || !("profitByRig" in payload) || !Array.isArray(payload.profitByRig)) {
    return { revenueByRig, expensesByRig };
  }

  for (const row of payload.profitByRig as unknown[]) {
    if (!row || typeof row !== "object") continue;
    const { id, name, revenue, expenses } = row as Record<string, unknown>;
    if (typeof id !== "string") continue;

    const rig = { id, name: typeof name === "string" ? name : id };
    if (isMoneyNumber(revenue)) revenueByRig.set(id, { ...rig, revenue });
    if (isMoneyNumber(expenses)) expensesByRig.set(id, { ...rig, amount: expenses });
  }

  return { revenueByRig, expensesByRig };
}

interface RigProfileMoney {
  moneyVisible: boolean;
  canEverSeeMoney: boolean;
  revenue?: unknown;
  expenses?: unknown;
}

export function rigProfileMoneyRows({ moneyVisible, canEverSeeMoney, revenue, expenses }: RigProfileMoney): [string, string][] {
  if (!moneyVisible && !canEverSeeMoney) return [];

  const moneyText = (value: unknown) => moneyVisible && isMoneyNumber(value) ? formatCurrency(value) : "Hidden";
  const profitability = moneyVisible && isMoneyNumber(revenue) && isMoneyNumber(expenses) ? revenue - expenses : undefined;
  return [
    ["Revenue", moneyText(revenue)],
    ["Expenses", moneyText(expenses)],
    ["Profitability", moneyText(profitability)],
  ];
}
