// dec4 §1 cost toggle for SERVER pages (Sentinel): a server component sends whatever it renders, and every prop it passes to a client
// component, to the browser; a client AccessGate only hides it. So money is left out on the server when canSeeCosts is false.
import type { UserRole } from "@prisma/client";

/** Rig profile: revenue, expenses, profit and estimated costs. Mechanic and Field never see them (unchanged); everyone else follows the toggle. */
export function rigFinancialsVisible(role: UserRole | string, costsVisible: boolean) {
  if (role === "MECHANIC" || role === "FIELD") return false;
  return costsVisible;
}

type RateLine = { unit: string; unitRate: number };
/** Project workspace: the contract rate and billing-line rates, or null when costs are hidden (nothing money-shaped reaches the page). */
export function projectPageMoney<L extends RateLine>(project: { contractRatePerM: number; billingRateItems: L[] }, costsVisible: boolean) {
  if (!costsVisible) return { visible: false as const, primaryContractRate: null, rateOf: (_line: L) => null };
  const primaryContractRate = project.billingRateItems.find((line) => line.unit.toLowerCase() === "meter")?.unitRate || project.contractRatePerM;
  return { visible: true as const, primaryContractRate, rateOf: (line: L) => line.unitRate };
}
