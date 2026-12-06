// Wave 2 live pricing (dec4 spec §2): billableAmount for a LIVE drill report, priced with the ProjectBillingRateItem lines in force on the report date.
// Reuses the M1 helpers in summary-billable.ts (ratesInForce, canonicalUnit, exact BigInt decimals, half-up cents); no pricing logic is repeated here.
// Pure: no database.
//
// Rules (unchanged where the old calculator had them, see docs/billing-live-pricing.md):
// - Rate in force on date D: same itemCode, active, effectiveFrom <= D (NULL = the project start date) and (effectiveTo NULL or D <= effectiveTo); with several dated
//   lines for one code the latest start wins.
// - The report has billable lines: each line is quantity x the rate in force, summed exactly, rounded half-up to cents once. A line with no rate in force, or whose
//   unit does not match the rate's unit, adds 0 and is listed (unpriced); it never falls back to the contract rate and never takes another date's rate.
// - A line whose rate in force is HELD (non-USD with no booked fxRate) leaves the whole report unpriced (amount 0, basis NONE), exactly like the drilling summaries:
//   it is never priced as USD, never falls back, and the other lines are not billed alone.
// - The report has NO billable lines: the legacy contract fallback, which is the old behaviour: metres x Project.contractRatePerM (whatever the contract type).
// - A report dated BEFORE the project start stays unpriced (amount 0, basis NONE), including when it would otherwise have used the contract fallback, and is
//   flagged beforeProjectStart so it is not a silent 0. The flag is carried next to the other review flags (noRate, unitMismatch, held).
import { addDec, canonicalUnit, decToCents, mulDec, normalizeItemCode, ratesInForce, toDec, type RateLine } from "./summary-billable";

export type ReportRateRow = { itemCode: string; unit: string; unitRate: number; effectiveFrom: Date | string | null; effectiveTo: Date | string | null; originalCurrency?: string | null; fxRate?: unknown | null; isActive?: boolean };
export type ReportLine = { itemCode: string; unit: string; quantity: number };
export type ReportBillable = {
  /** Fixed 2-decimal text, half-up. */
  amount: string;
  basis: "LINES" | "CONTRACT" | "NONE";
  /** Line item codes with no rate in force on the report date (add 0). */
  noRate: string[];
  /** Line item codes whose unit differs from the rate in force (add 0). */
  unitMismatch: string[];
  /** Line item codes whose rate in force is held (non-USD, no booked FX rate): the report is left unpriced. */
  held: string[];
  /** Set when the report date is before the project start: unpriced and flagged for review (not a silent 0). */
  beforeProjectStart?: boolean;
};

export const isoDay = (d: Date | string) => (typeof d === "string" ? d.slice(0, 10) : d.toISOString().slice(0, 10));

/** A stored amount (including a priced 0) is a number we can show as-is. The column is NOT NULL DEFAULT 0, so "missing" never happens for a stored row. */
export function hasStoredBillableAmount(value: unknown): value is number {
  return value != null && value !== "" && Number.isFinite(Number(value));
}

export function isBeforeProjectStart(reportDate: Date | string, projectStart: Date | string | null | undefined): boolean {
  return Boolean(projectStart) && isoDay(reportDate) < isoDay(projectStart as Date | string);
}

/** The review-flag payload already used on the audit row (noRate / unitMismatch / held); beforeProjectStart is included when set. */
export function unpricedFlags(pricing: Pick<ReportBillable, "noRate" | "unitMismatch" | "held" | "beforeProjectStart"> & { moveUnbilled?: string[] }) {
  return {
    noRate: pricing.noRate,
    unitMismatch: pricing.unitMismatch,
    held: pricing.held,
    // F-SS7: a recorded rig move that nothing bills (a SETUP_HOURS rate is in force and no set-up hours were entered)
    ...(pricing.moveUnbilled?.length ? { moveUnbilled: pricing.moveUnbilled } : {}),
    ...(pricing.beforeProjectStart ? { beforeProjectStart: true as const } : {})
  };
}

export function priceReportBillable(input: {
  reportDate: Date | string;
  projectStart: Date | string;
  lines: readonly ReportLine[] | null | undefined;
  rates: readonly ReportRateRow[] | null | undefined;
  metres: number;
  contractRatePerM: number;
}): ReportBillable {
  if (isBeforeProjectStart(input.reportDate, input.projectStart)) {
    return { amount: "0.00", basis: "NONE", noRate: [], unitMismatch: [], held: [], beforeProjectStart: true };
  }
  const lines = Array.isArray(input.lines) ? input.lines : [];
  if (lines.length === 0) {
    // Legacy contract fallback (the old calculator's behaviour, kept): metres x contractRatePerM; a bad value is 0.
    const metres = Number(input.metres ?? 0), rate = Number(input.contractRatePerM ?? 0);
    const ok = Number.isFinite(metres) && metres >= 0 && Number.isFinite(rate) && rate >= 0;
    const amount = ok ? decToCents(mulDec(toDec(metres), toDec(rate))) : "0.00";
    return { amount, basis: amount !== "0.00" ? "CONTRACT" : "NONE", noRate: [], unitMismatch: [], held: [] };
  }
  const rateLines: Array<RateLine & { held: boolean }> = (input.rates ?? []).filter((r) => r.isActive !== false).map((r) => ({
    itemCode: r.itemCode, unit: r.unit, unitRate: r.unitRate, effectiveFrom: r.effectiveFrom ? isoDay(r.effectiveFrom) : null, effectiveTo: r.effectiveTo ? isoDay(r.effectiveTo) : null,
    // Same test as the drilling-summary loader: a non-USD original with no booked FX rate is held.
    held: Boolean(r.originalCurrency && r.originalCurrency.trim().toUpperCase() !== "USD" && (r.fxRate === null || r.fxRate === undefined))
  })).filter((r) => Number.isFinite(Number(r.unitRate)) && Number(r.unitRate) >= 0 && r.unit.trim() !== "");
  const inForce = new Map(ratesInForce(rateLines, isoDay(input.reportDate), isoDay(input.projectStart)).map((r) => [r.itemCode, r as RateLine & { held: boolean }]));

  const noRate: string[] = [], unitMismatch: string[] = [], held: string[] = [];
  let total = { n: 0n, s: 0 };
  for (const line of lines) {
    const code = normalizeItemCode(line.itemCode);
    if (!code) continue;
    const quantity = Number(line.quantity ?? 0);
    if (!Number.isFinite(quantity) || quantity < 0) continue;
    const rate = inForce.get(code);
    if (!rate) { noRate.push(code); continue; }
    if (rate.held) { held.push(code); continue; }
    if (canonicalUnit(line.unit) !== canonicalUnit(rate.unit)) { unitMismatch.push(code); continue; }
    total = addDec(total, mulDec(toDec(quantity), toDec(rate.unitRate)));
  }
  if (held.length > 0) return { amount: "0.00", basis: "NONE", noRate, unitMismatch, held };
  return { amount: decToCents(total), basis: "LINES", noRate, unitMismatch, held };
}

/** The columns the pricer needs from ProjectBillingRateItem (active lines only: an inactive line is never in force). */
export const reportRateSelect = { projectId: true, itemCode: true, unit: true, unitRate: true, effectiveFrom: true, effectiveTo: true, originalCurrency: true, fxRate: true } as const;

/**
 * Legacy rule, shared by the list and the spending summary (F-P1 / F-P3): a report's STORED amount is the truth (it is priced when the report is created or edited, and
 * a later rate edit never changes it). The only thing recomputed at read time is a legacy row that was never priced: stored amount 0, the report HAS billable lines, and it
 * is not dated before the project start. (The column is NOT NULL DEFAULT 0, so "never priced" shows as 0, not as a missing value.) A report with no lines keeps its stored
 * 0 (the contract fallback was applied at save time), and one before the project start stays unpriced.
 */
export function shouldRecomputeLegacyAmount(
  report: { billableAmount: unknown; date: Date | string; billableLines?: readonly unknown[] | null },
  projectStart: Date | string | null | undefined
): boolean {
  const stored = hasStoredBillableAmount(report.billableAmount) ? Number(report.billableAmount) : 0;
  return stored === 0 && (report.billableLines?.length ?? 0) > 0 && !isBeforeProjectStart(report.date, projectStart);
}

/** The amount to show for a report: the stored one, or (legacy rule above only) the live price of its lines on its date. */
export function reportBillableAmount(
  report: { billableAmount: unknown; date: Date | string; billableLines?: readonly ReportLine[] | null; totalMetersDrilled: number },
  context: { projectStart: Date | string; rates: readonly ReportRateRow[] | null | undefined; contractRatePerM: number }
): number {
  if (!shouldRecomputeLegacyAmount(report, context.projectStart)) return hasStoredBillableAmount(report.billableAmount) ? Number(report.billableAmount) : 0;
  return Number(priceReportBillable({
    reportDate: report.date, projectStart: context.projectStart, lines: report.billableLines ?? [], rates: context.rates, metres: report.totalMetersDrilled, contractRatePerM: context.contractRatePerM
  }).amount);
}
