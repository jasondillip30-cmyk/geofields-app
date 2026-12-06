// Cost visibility (dec4 spec §1). ONE server helper for redacting cost figures from values a viewer may not see. Scout F2: the audit log
// returned billable_amount / billable_basis (drilling replace history) to every reports:view role. Costs = project money, expenses, invoices,
// revenue, margins and billing rates; NOT pay (pay keeps its own fixed path in pay-visibility.ts).
// Step 2 (cost toggle): `canSeeCosts` comes from the per-company, per-role setting (cost-visibility-server.ts). This file is client-safe.
import type { UserRole } from "@prisma/client";

import { canAccess, type Permission } from "@/lib/auth/permissions";

export const COST_ROLES: readonly UserRole[] = ["ADMIN", "MANAGER", "OFFICE", "STAFF", "MECHANIC", "FIELD"];
/** Spec §1 defaults: ON for Admin, Manager and Office; OFF for every other role. A stored row overrides the default. */
export const DEFAULT_COST_VISIBILITY: Readonly<Record<UserRole, boolean>> = { ADMIN: true, MANAGER: true, OFFICE: true, STAFF: false, MECHANIC: false, FIELD: false };
/**
 * Permissions that expose money (project money, expenses, invoices, revenue, margins, rates). expenses:manual is capture, not cost: see
 * expense-capture-visibility.ts. When costs are hidden for a role these are
 * denied on top of the role matrix. Showing costs never grants them: the toggle may only take cost access away (spec §1 exception to the
 * add-only grant model), a role without finance:view still has none when its costs are ON.
 */
export const COST_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>(["finance:view", "finance:edit"]);
export const isCostPermission = (permission: Permission) => COST_PERMISSIONS.has(permission);
/** canAccess plus the cost toggle. `costsVisible` undefined (not loaded yet) falls back to the role default. */
export function canAccessWithCosts(role: UserRole, permission: Permission, costsVisible: boolean | null | undefined) {
  if (!canAccess(role, permission)) return false;
  if (!isCostPermission(permission)) return true;
  return costsVisible ?? DEFAULT_COST_VISIBILITY[role] ?? false;
}

export const HIDDEN_COST = "hidden" as const;

/** A money value as the client receives it: a number, or "hidden" when costs are off for the viewer. */
export type MaybeHiddenMoney = number | typeof HIDDEN_COST;
export const isHiddenMoney = (value: unknown): value is typeof HIDDEN_COST => value === HIDDEN_COST;
/** Keeps a redacted value as "hidden" and turns anything else into a number (missing = 0). Never turns "hidden" into 0. */
export const keepHiddenMoney = (value: unknown): MaybeHiddenMoney => (isHiddenMoney(value) ? HIDDEN_COST : Number(value || 0));
/** Safe number for client maths (sorting, severity scores): "hidden" and non-numbers count as 0, never NaN. */
export const moneyNumber = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
/** Display text for a money value: "Hidden" for a redacted one, otherwise `format(value)`. */
export const formatMoneyOrHidden = (value: unknown, format: (n: number) => string): string =>
  isHiddenMoney(value) ? "Hidden" : format(moneyNumber(value));

/** Cost keys, compared case-insensitively with `_` removed (billable_amount == billableAmount). Redacted wherever they appear. */
const COST_KEYS = new Set([
  "billableamount", "billablebasis", "unitrate", "contractrateperm", "contractdayrate", "contractlumpsumvalue", "originalamount",
  "billableactivity", "calculatedbillableamount", "revenue", "margin", "marginpercent", "profit", "invoiceamount", "invoicetotal", "totalbillable", "totalrevenue", "totalcost", "costpermeter", "unitcost",
  // generic money names (dec4 fix): safe because this only runs on money-bearing responses and audit entries
  "amount", "total", "price", "fxrate", "approvedintentamount", "budgetamount", "addedvalue",
  "expenses", "totalexpenses", "grossprofit", "profitmarginpercent", "totalrecognizedspend", "breakdowncost", "maintenancecost", "stockreplenishmentcost", "operatingcost", "otherunlinkedcost",
  // F-CT7: purchase requisition estimates count as costs (money only, none of these is a count)
  "estimatedtotalcost", "estimatedunitcost", "approvedtotalcost", "actualpostedcost", "estimatedamount",
  // F-CT8: receipt-intake movement audit writes lineTotal (Scout: still visible with costs OFF). Compared case-insensitively with '_' removed.
  "linetotal",
  // Sentinel S1 (Redesign A review): summary/profit totals, so a later omitCostFields / redactCostFields call cannot miss them
  "totalcostpermeter", "income", "netcashflow", "totalprofit",
  // Sentinel sweep L4 (Scout QA ff390f4): rig cost rates
  "costrateperday", "costrateperhour",
  // Sentinel (Re-test ce5afa3): inventory and invoice money names that were missing. Only the shapers read this set; the inventory routes do not run
  // them, so Staff and Mechanic keep inventory costs (Jason, 2026-12-05).
  "inventoryvalue", "totalvalue", "availableapprovedvalue", "usedvalue", "recognizedinventorycost", "totalpurchasecost", "latestpurchaseunitcost", "totalpaid", "outstandingamount"
]);
const norm = (key: string) => key.replace(/_/g, "").toLowerCase();
export const isCostKey = (key: string) => COST_KEYS.has(norm(key));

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
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value; // Date, Decimal, ...: kept as they are
  const rec = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const changeOfCost = typeof rec.field === "string" && isCostKey(rec.field);
  for (const [k, v] of Object.entries(rec)) {
    if (isCostKey(k) || (changeOfCost && (k === "old" || k === "new"))) out[k] = HIDDEN_COST;
    else out[k] = walk(v);
  }
  return out;
}

/**
 * Redesign A (Field money): a copy of `value` with every cost key REMOVED (not replaced by "hidden", never zero). For a viewer who can never see
 * money (no finance:view: Field, Mechanic, Staff) there is nothing for a "Hidden" marker to stand for, so the key is simply not in the payload.
 * Same key rules as redactCostFields (isCostKey, and the old/new of a cost `field` change entry). `canSee` = true returns the value as is.
 */
export function omitCostFields<T>(value: T, canSee: boolean): T {
  if (canSee) return value;
  return omitWalk(value) as T;
}
function omitWalk(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(omitWalk);
  if (!value || typeof value !== "object") return value;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return value; // Date, Decimal, ...: kept as they are
  const rec = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  const changeOfCost = typeof rec.field === "string" && isCostKey(rec.field);
  for (const [k, v] of Object.entries(rec)) {
    if (isCostKey(k) || (changeOfCost && (k === "old" || k === "new"))) continue;
    out[k] = omitWalk(v);
  }
  return out;
}
