// Wave 2, dec4 spec §2: billableAmount for an imported daily drilling summary, computed ONCE (at import, or on an approved re-import replace)
// from the rate card in force on the summary date. Reuses the live calculator (src/lib/drill-report-billable-amount.ts). Pure: no database.
// Never creates an invoice, payment, revenue or stock row. The amount is internal: APIs and screens do not show it (a cost-visibility toggle
// decides that later).
//
// Rules:
// - Rate in force on date D: same itemCode, effectiveFrom <= D (NULL = the project start date) and (effectiveTo NULL or D <= effectiveTo).
// - A summary yields up to two billable lines: METER_DRILLED x metres (unit m) and WORK_TIME x work hours (unit hr). A line counts only when a
//   rate with its itemCode is in force. If at least one line has such a rate, the amount is the sum of quantity x unitRate over the lines whose
//   unit also matches (synonyms: m / metre / meter / metres / meters; hr / hour / hours / hrs); a code match with a different unit is listed as
//   a unit mismatch and adds 0.
// - No line has a rate in force: contract fallback. PER_METER = metres x contractRatePerM; DAY_RATE = one contractDayRate per project and day
//   (the caller passes dayRateAlreadyTaken for the second and later rows of the same project-day); LUMP_SUM = 0 (the lump sum stays on the
//   project). Nothing to bill = basis NONE, amount 0.
import { calculateDrillReportBillableAmount } from "@/lib/drill-report-billable-amount";

export type BillableBasis = "LINES" | "PER_METER" | "DAY_RATE" | "LUMP_SUM" | "NONE";
export type RateLine = { itemCode: string; unit: string; unitRate: number; effectiveFrom: string | null; effectiveTo: string | null };
export type ContractTerms = { contractType: "PER_METER" | "DAY_RATE" | "LUMP_SUM"; contractRatePerM: number; contractDayRate: number; projectStart: string };
export type SummaryMeasures = { isoDate: string; metres: string | null; workHours: string | null };
export type SummaryBillable = { amount: string; basis: BillableBasis; unmatched: string[]; unitMismatch: string[] };

const UNIT_SYNONYMS: Record<string, string> = {
  m: "m", metre: "m", meter: "m", metres: "m", meters: "m", mtr: "m",
  hr: "hr", hrs: "hr", hour: "hr", hours: "hr", h: "hr"
};
export function canonicalUnit(unit: string): string {
  const u = unit.trim().toLowerCase();
  return UNIT_SYNONYMS[u] ?? u;
}
export const normalizeItemCode = (code: string) => code.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "");

/** The rate lines in force on isoDate (YYYY-MM-DD). With several dated lines for one code (overlaps are blocked at import), the latest start wins. */
export function ratesInForce(rates: readonly RateLine[], isoDate: string, projectStart: string): RateLine[] {
  const byCode = new Map<string, RateLine & { from: string }>();
  for (const r of rates) {
    const from = r.effectiveFrom ?? projectStart;
    if (from > isoDate) continue;
    if (r.effectiveTo && isoDate > r.effectiveTo) continue;
    const code = normalizeItemCode(r.itemCode);
    const cur = byCode.get(code);
    if (!cur || from > cur.from) byCode.set(code, { ...r, itemCode: code, from });
  }
  return [...byCode.values()].map(({ from: _from, ...r }) => r);
}

const toNumber = (v: string | null) => (v == null || v === "" ? 0 : Number(v));
/** Half-up to cents, as text (never a float in storage). */
export function toCents(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return "0.00";
  return (Math.round((value + Number.EPSILON) * 100) / 100).toFixed(2);
}

export function summaryBillable(s: SummaryMeasures, contract: ContractTerms, rates: readonly RateLine[], dayRateAlreadyTaken = false): SummaryBillable {
  const inForce = new Map(ratesInForce(rates, s.isoDate, contract.projectStart).map((r) => [r.itemCode, r]));
  const derived = [
    { itemCode: "METER_DRILLED", unit: "m", quantity: toNumber(s.metres) },
    { itemCode: "WORK_TIME", unit: "hr", quantity: toNumber(s.workHours) }
  ].filter((l) => l.quantity > 0);
  const withRate = derived.filter((l) => inForce.has(l.itemCode));
  const unmatched = derived.filter((l) => !inForce.has(l.itemCode)).map((l) => l.itemCode);
  if (withRate.length > 0) {
    const unitMismatch = withRate.filter((l) => canonicalUnit(inForce.get(l.itemCode)!.unit) !== l.unit).map((l) => l.itemCode);
    const amount = calculateDrillReportBillableAmount({
      billableLines: withRate,
      activeRateItems: withRate.map((l) => { const r = inForce.get(l.itemCode)!; return { itemCode: r.itemCode, unit: canonicalUnit(r.unit), unitRate: r.unitRate }; }),
      fallbackMeters: 0,
      fallbackContractRate: 0
    });
    return { amount: toCents(amount), basis: "LINES", unmatched, unitMismatch };
  }
  if (contract.contractType === "PER_METER") {
    const amount = calculateDrillReportBillableAmount({ billableLines: [], activeRateItems: [], fallbackMeters: toNumber(s.metres), fallbackContractRate: contract.contractRatePerM });
    return { amount: toCents(amount), basis: amount > 0 ? "PER_METER" : "NONE", unmatched, unitMismatch: [] };
  }
  if (contract.contractType === "DAY_RATE") {
    if (dayRateAlreadyTaken || !(contract.contractDayRate > 0)) return { amount: "0.00", basis: dayRateAlreadyTaken ? "DAY_RATE" : "NONE", unmatched, unitMismatch: [] };
    return { amount: toCents(contract.contractDayRate), basis: "DAY_RATE", unmatched, unitMismatch: [] };
  }
  return { amount: "0.00", basis: "LUMP_SUM", unmatched, unitMismatch: [] };
}
