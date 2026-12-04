// Cost visibility (dec4 spec §1). ONE server helper for redacting cost figures from values a viewer may not see. Scout F2: the audit log
// returned billable_amount / billable_basis (drilling replace history) to every reports:view role. Costs = project money, expenses, invoices,
// revenue, margins and billing rates; NOT pay (pay keeps its own fixed path in pay-visibility.ts).
// Step 1 (billing-feed fix): only ADMIN sees cost fields. Step 2 (cost toggle) decides `canSeeCosts` per company and role.
import type { UserRole } from "@prisma/client";

export const HIDDEN_COST = "hidden" as const;

/** Cost keys, compared case-insensitively with `_` removed (billable_amount == billableAmount). Redacted wherever they appear. */
const COST_KEYS = new Set([
  "billableamount", "billablebasis", "unitrate", "contractrateperm", "contractdayrate", "contractlumpsumvalue", "originalamount",
  "revenue", "margin", "marginpercent", "profit", "invoiceamount", "invoicetotal", "totalbillable", "totalrevenue", "totalcost", "costpermeter", "unitcost"
]);
const norm = (key: string) => key.replace(/_/g, "").toLowerCase();
export const isCostKey = (key: string) => COST_KEYS.has(norm(key));

/** Step 1 rule: costs are shown to ADMIN only. Step 2 replaces this with the per-company, per-role setting. */
export const canSeeCostsByRole = (role: UserRole | string | null | undefined) => role === "ADMIN";

/**
 * Deep copy of `value` with every cost key replaced by "hidden". A `{ field, old, new }` change entry (audited replace history) whose `field`
 * is a cost key keeps its field name but hides old and new. Non-objects are returned unchanged. `canSee` = true returns the value as is.
 */
export function redactCostFields<T>(value: T, canSee: boolean): T {
  if (canSee) return value;
  return walk(value) as T;
}
function walk(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(walk);
  if (!value || typeof value !== "object") return value;
  const rec = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const changeOfCost = typeof rec.field === "string" && isCostKey(rec.field);
  for (const [k, v] of Object.entries(rec)) {
    if (isCostKey(k) || (changeOfCost && (k === "old" || k === "new"))) out[k] = HIDDEN_COST;
    else out[k] = walk(v);
  }
  return out;
}
