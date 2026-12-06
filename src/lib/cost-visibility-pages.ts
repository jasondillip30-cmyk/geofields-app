// dec4 §1 cost toggle for SERVER pages (Sentinel): a server component sends whatever it renders, and every prop it passes to a client
// component, to the browser; a client AccessGate only hides it. So money is left out on the server when canSeeCosts is false.
import type { UserRole } from "@prisma/client";

import { canAccess } from "@/lib/auth/permissions";
import { canAccessWithCosts, DEFAULT_COST_VISIBILITY, omitCostFields, redactCostFields } from "@/lib/cost-visibility";

/**
 * F-ST1 (Scout): may this role see MONEY on a server page? Needs finance:view in the role matrix AND the cost toggle ON. The toggle only takes
 * away; ON never grants a permission the role does not have (docs/cost-visibility.md), so a STAFF role with costs ON still sees no money.
 * `costsVisible` is the canSeeCosts(role) value.
 */
export function pageMoneyVisible(role: UserRole | string | null | undefined, costsVisible: boolean) {
  if (!role || !(role in DEFAULT_COST_VISIBILITY)) return false; // unknown role: fail closed (canAccess would throw)
  return canAccessWithCosts(role as UserRole, "finance:view", costsVisible);
}

/**
 * Redesign A (Field money, server side): the one way a list or detail API shapes money for the viewer's role.
 *  - may see money (finance:view AND the toggle): the value as it is;
 *  - can never see money (no finance:view: Field, Mechanic, Staff; the toggle ON does not grant it): every cost key is OMITTED from the JSON, so
 *    nothing money-shaped reaches the browser and a page cannot paint a fake $0 for a missing figure;
 *  - has finance:view but the toggle is OFF (Admin / Manager / Office): the existing "hidden" marker, so their pages can say "Hidden".
 * Never weakens redactCostFields: it only adds the omit step and closes the gap where a toggle ON for a role without finance:view used to pass.
 */
export function shapeMoneyForRole<T>(value: T, role: UserRole | string | null | undefined, costsVisible: boolean | null | undefined): T {
  if (pageMoneyVisible(role, costsVisible === true)) return value;
  const roleCanEverSeeMoney = Boolean(role) && role! in DEFAULT_COST_VISIBILITY && canAccess(role as UserRole, "finance:view");
  return roleCanEverSeeMoney ? redactCostFields(value, false) : omitCostFields(value, false);
}

/**
 * Sentinel sweep (L4 rigs, L5 consumables, Field L12): for a route whose money a role with finance:view still needs as plain numbers (rig setup
 * edits the rates, the plod form prices consumables), only a role WITHOUT finance:view loses the money keys (omitted, never "hidden", never 0).
 * The cost toggle plays no part: ON never grants it. An unknown role fails closed.
 */
export function omitMoneyWithoutFinanceView<T>(value: T, role: UserRole | string | null | undefined): T {
  const known = Boolean(role) && role! in DEFAULT_COST_VISIBILITY;
  return known && canAccess(role as UserRole, "finance:view") ? value : omitCostFields(value, false);
}

/** Rig profile: revenue, expenses, profit and estimated costs. Mechanic and Field never see them (unchanged); everyone else needs finance:view AND the toggle. */
export function rigFinancialsVisible(role: UserRole | string, costsVisible: boolean) {
  if (role === "MECHANIC" || role === "FIELD") return false;
  return pageMoneyVisible(role, costsVisible);
}

type RateLine = { unit: string; unitRate: number };
/** Project workspace: the contract rate and billing-line rates, or null when costs are hidden (nothing money-shaped reaches the page). */
export function projectPageMoney<L extends RateLine>(project: { contractRatePerM: number; billingRateItems: L[] }, costsVisible: boolean) {
  if (!costsVisible) return { visible: false as const, primaryContractRate: null, rateOf: (_line: L) => null };
  const primaryContractRate = project.billingRateItems.find((line) => line.unit.toLowerCase() === "meter")?.unitRate || project.contractRatePerM;
  return { visible: true as const, primaryContractRate, rateOf: (line: L) => line.unitRate };
}

/**
 * Query shapes for the project and rig SERVER pages. When costs are hidden the money is never READ: the page does not select the contract fields or the rate-line rates
 * (project) nor the report amounts (rig), instead of selecting them and leaving them out of the markup. The visible shape is the one the pages always used.
 */
export const PROJECT_MONEY_FIELDS = { contractRatePerM: true, contractDayRate: true, contractLumpSumValue: true } as const;
export function projectPageQuery(costsVisible: boolean) {
  return {
    /** Prisma `omit` for the project row: undefined when costs are visible. */
    omit: costsVisible ? undefined : PROJECT_MONEY_FIELDS,
    rateLineSelect: {
      itemCode: true,
      label: true,
      unit: true,
      drillingStageLabel: true,
      depthBandStartM: true,
      depthBandEndM: true,
      // dated rate history (not money): the page shows the line in force today, so it needs the dates whatever the toggle says
      effectiveFrom: true,
      effectiveTo: true,
      ...(costsVisible ? { unitRate: true } : {})
    }
  };
}
export function rigPageDrillReportSelect(hideFinancials: boolean) {
  // Visible: id, project and date too, because the stored amounts are read through withStoredBillableAmounts (a legacy never-priced row is priced on its own date).
  return hideFinancials
    ? ({ totalMetersDrilled: true } as const)
    : ({ id: true, projectId: true, date: true, totalMetersDrilled: true, billableAmount: true } as const);
}
