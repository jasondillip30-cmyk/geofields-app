// Atlas list prices (Jason approved 5 Dec 2026): Starter / Professional / Business / Enterprise, USD, 15% annual
// prepay. Pilot is not a priced plan (complimentary for company #1). Self-serve trials are Starter and Professional only.
export const ANNUAL_PREPAY_DISCOUNT = 0.15;

export const PLAN_CODES = ["starter", "professional", "business", "enterprise", "pilot"] as const;
export type PlanCode = (typeof PLAN_CODES)[number];
export type PricedPlanCode = Exclude<PlanCode, "pilot">;
export type PlanInterval = "monthly" | "annual";

export type PlanDefinition = {
  code: PlanCode;
  name: string;
  currency: "USD";
  monthlyUsd: number;
  rigRange: { min: number; max: number | null };
  /** Maximum active rigs; null means no cap (Enterprise contact-us, and Pilot). */
  rigCap: number | null;
  contactUs: boolean;
  selfServeTrial: boolean;
};

export const PLAN_CATALOG: PlanDefinition[] = [
  { code: "starter", name: "Starter", currency: "USD", monthlyUsd: 500, rigRange: { min: 1, max: 3 }, rigCap: 3, contactUs: false, selfServeTrial: true },
  { code: "professional", name: "Professional", currency: "USD", monthlyUsd: 1750, rigRange: { min: 4, max: 10 }, rigCap: 10, contactUs: false, selfServeTrial: true },
  { code: "business", name: "Business", currency: "USD", monthlyUsd: 3500, rigRange: { min: 11, max: 20 }, rigCap: 20, contactUs: false, selfServeTrial: false },
  { code: "enterprise", name: "Enterprise", currency: "USD", monthlyUsd: 4500, rigRange: { min: 21, max: null }, rigCap: null, contactUs: true, selfServeTrial: false },
  { code: "pilot", name: "Pilot / complimentary", currency: "USD", monthlyUsd: 0, rigRange: { min: 1, max: null }, rigCap: null, contactUs: false, selfServeTrial: false }
];

const byCode = new Map(PLAN_CATALOG.map((plan) => [plan.code, plan]));

export function planByCode(code: string): PlanDefinition {
  const plan = byCode.get(code as PlanCode);
  if (!plan) throw new Error(`Unknown plan: ${code}`);
  return plan;
}

export function isPlanCode(value: string): value is PlanCode {
  return byCode.has(value as PlanCode);
}

export function isPricedPlanCode(value: string): value is PricedPlanCode {
  return isPlanCode(value) && value !== "pilot";
}

export function selfServeTrialCodes(): PricedPlanCode[] {
  return PLAN_CATALOG.filter((plan) => plan.selfServeTrial).map((plan) => plan.code as PricedPlanCode);
}

/** Paid plans a platform operator may assign when marking an ex-pilot company paid (not Enterprise, not Pilot). */
export function markPaidPlanCodes(): PricedPlanCode[] {
  return PLAN_CATALOG.filter((plan) => plan.code !== "pilot" && !plan.contactUs).map((plan) => plan.code as PricedPlanCode);
}

export function isMarkPaidPlanCode(value: string): value is PricedPlanCode {
  return markPaidPlanCodes().includes(value as PricedPlanCode);
}

/** Annual prepay in USD (15% off 12 months), rounded to the nearest dollar. */
export function annualPriceUsd(monthlyUsd: number): number {
  return Math.round(monthlyUsd * 12 * (1 - ANNUAL_PREPAY_DISCOUNT));
}

export function priceUsd(plan: PlanDefinition, interval: PlanInterval): number {
  return interval === "annual" ? annualPriceUsd(plan.monthlyUsd) : plan.monthlyUsd;
}
