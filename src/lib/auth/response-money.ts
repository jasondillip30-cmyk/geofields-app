import { canAccess } from "@/lib/auth/permissions";

// Money keys that roles without finance:view must never receive in an API response.
// Exact key match, applied recursively. The key is omitted (not nulled).
export const RESPONSE_MONEY_KEYS: ReadonlySet<string> = new Set([
  "billableAmount",
  "calculatedBillableAmount",
  "billableActivity",
  "contractRatePerM",
  "contractDayRate",
  "contractLumpSumValue",
  "budgetAmount",
  "unitRate",
  "unitCost",
  "costRatePerDay",
  "costRatePerHour",
  "addedValue",
  "inventoryValue",
  "totalValue",
  "availableApprovedValue",
  "usedValue",
  "recognizedInventoryCost",
  "totalPurchaseCost",
  "latestPurchaseUnitCost",
  "totalPaid",
  "outstandingAmount",
  "revenue",
  "totalCost",
  "amount"
]);

type Role = Parameters<typeof canAccess>[0];

// Returns the value unchanged for finance:view roles; otherwise a copy without money keys.
// Use the server session role, never a client-supplied one.
export function omitResponseMoneyFields<T>(value: T, role: Role): T {
  if (canAccess(role, "finance:view")) return value;
  return omitMoneyKeys(value) as T;
}

function omitMoneyKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(omitMoneyKeys);
  if (!value || typeof value !== "object") return value;
  // Keep Date and other non-plain objects as they are.
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value;
  const out: Record<string, unknown> = {};
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (RESPONSE_MONEY_KEYS.has(key)) continue;
    out[key] = omitMoneyKeys(child);
  }
  return out;
}
