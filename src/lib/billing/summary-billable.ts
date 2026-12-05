// Wave 2, dec4 spec §2: billableAmount for an imported daily drilling summary, computed ONCE (at import, or on an approved re-import replace)
// from the rate card in force on the summary date. Reuses the live calculator (src/lib/drill-report-billable-amount.ts). Pure: no database.
// Never creates an invoice, payment, revenue or stock row. The amount is internal: APIs and screens do not show it (a cost-visibility toggle
// decides that later).
//
// Rules:
// - Rate in force on date D: same itemCode, effectiveFrom <= D (NULL = the project start date) and (effectiveTo NULL or D <= effectiveTo); with several, the latest start wins (see ratesInForce).
// - A summary yields up to two billable lines: METER_DRILLED x metres (unit m) and WORK_TIME x work hours (unit hr). A line counts only when a
//   rate with its itemCode is in force. If at least one line has such a rate, the amount is the sum of quantity x unitRate over the lines whose
//   unit also matches (synonyms: m / metre / meter / metres / meters; hr / hour / hours / hrs); a code match with a different unit is listed as
//   a unit mismatch and adds 0.
// - No line has a rate in force: contract fallback. PER_METER = metres x contractRatePerM; DAY_RATE = one contractDayRate per project and day
//   (the caller passes dayRateAlreadyTaken for the second and later rows of the same project-day); LUMP_SUM = 0 (the lump sum stays on the
//   project). Nothing to bill = basis NONE, amount 0.

export type BillableBasis = "LINES" | "PER_METER" | "DAY_RATE" | "LUMP_SUM" | "NONE";
export type RateLine = { itemCode: string; unit: string; unitRate: number; effectiveFrom: string | null; effectiveTo: string | null; held?: boolean; /** false = never in force (a removed or archived line). Absent = active. */ isActive?: boolean };
export type ContractTerms = { contractType: "PER_METER" | "DAY_RATE" | "LUMP_SUM"; contractRatePerM: number; contractDayRate: number; projectStart: string };
export type SummaryMeasures = { isoDate: string; metres: string | null; workHours: string | null; packMoves?: string | null };
/** missingSource: a rate is in force for a code whose quantity the summary cannot supply (STANDBY: the import has no standby-hours field). notWhole: RIG_MOVE rate in force but the pack-move value is not a whole number of moves. Both add 0 and are REVIEW lines. */
export type SummaryBillable = { amount: string; basis: BillableBasis; unmatched: string[]; unitMismatch: string[]; held?: string[]; missingSource?: string[]; notWhole?: string[] };

const UNIT_SYNONYMS: Record<string, string> = {
  m: "m", metre: "m", meter: "m", metres: "m", meters: "m", mtr: "m",
  hr: "hr", hrs: "hr", hour: "hr", hours: "hr", h: "hr",
  move: "move", moves: "move"
};
export function canonicalUnit(unit: string): string {
  const u = unit.trim().toLowerCase();
  return UNIT_SYNONYMS[u] ?? u;
}
export const normalizeItemCode = (code: string) => code.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "");

/**
 * The rate lines in force on isoDate (YYYY-MM-DD): ONE line per item code, always.
 * In force = effectiveFrom <= D (NULL = the project start date) and (effectiveTo NULL or D <= effectiveTo); both ends inclusive.
 * Overlap rule (dated rate history, migration 20261204180000): when several lines of one code are in force on D, the one with the LATEST start wins
 * (a newer line supersedes an older open-ended one without closing it). A tie on the start day can only be a NULL-from line and a line dated exactly the
 * project start: the line with an explicit date wins. The table's unique indexes forbid any further tie; if two identical rows were ever passed the first stays.
 */
export function ratesInForce<T extends RateLine>(rates: readonly T[], isoDate: string, projectStart: string): T[] {
  const byCode = new Map<string, { row: T; from: string; explicit: boolean }>();
  for (const r of rates) {
    if (r.isActive === false) continue; // an inactive line is never in force, whatever its dates
    const from = r.effectiveFrom ?? projectStart;
    if (from > isoDate) continue;
    if (r.effectiveTo && isoDate > r.effectiveTo) continue;
    const code = normalizeItemCode(r.itemCode);
    const explicit = r.effectiveFrom != null;
    const cur = byCode.get(code);
    if (!cur || from > cur.from || (from === cur.from && explicit && !cur.explicit)) byCode.set(code, { row: { ...r, itemCode: code }, from, explicit });
  }
  return [...byCode.values()].map((x) => x.row);
}

// ---- exact money (Scout F1): scaled BigInt decimals, ROUND_HALF_UP to cents; never a float product ----
export type Dec = { n: bigint; s: number }; // value = n / 10^s
const POW10 = (k: number) => 10n ** BigInt(k);
/** A decimal string or a JS number (its shortest round-trip text, e.g. 1930.215) as an exact scaled integer. */
export function toDec(value: string | number | null | undefined): Dec {
  if (value == null || value === "") return { n: 0n, s: 0 };
  const text = typeof value === "number" ? (Number.isFinite(value) ? String(value) : "0") : value.trim();
  const m = /^([+-]?)(\d*)(?:\.(\d*))?(?:e([+-]?\d+))?$/i.exec(text);
  if (!m || (m[2] === "" && (m[3] ?? "") === "")) throw new Error(`Not a decimal number: ${text.slice(0, 40)}`);
  const digits = (m[2] || "0") + (m[3] ?? "");
  let s = (m[3] ?? "").length - Number(m[4] ?? 0);
  let n = BigInt(digits);
  if (s < 0) { n *= POW10(-s); s = 0; }
  return { n: m[1] === "-" ? -n : n, s };
}
export const mulDec = (a: Dec, b: Dec): Dec => ({ n: a.n * b.n, s: a.s + b.s });
export const addDec = (a: Dec, b: Dec): Dec => { const s = Math.max(a.s, b.s); return { n: a.n * POW10(s - a.s) + b.n * POW10(s - b.s), s }; };
const positive = (d: Dec) => d.n > 0n;
/** ROUND_HALF_UP to cents, as fixed 2-decimal text; zero or negative gives "0.00". */
export function decToCents(d: Dec): string {
  if (d.n <= 0n) return "0.00";
  const cents = d.s <= 2 ? d.n * POW10(2 - d.s) : (d.n * 2n + POW10(d.s - 2)) / (2n * POW10(d.s - 2));
  const t = cents.toString().padStart(3, "0");
  return `${t.slice(0, -2)}.${t.slice(-2)}`;
}
/** quantity x rate, half-up to cents (exact). */
export const lineCents = (quantity: string | number, rate: string | number) => decToCents(mulDec(toDec(quantity), toDec(rate)));
/** Kept for callers: half-up to cents of a number via its decimal text (no float multiply). */
export const toCents = (value: number) => (Number.isFinite(value) ? decToCents(toDec(value)) : "0.00");

const isWhole = (d: Dec) => d.n % POW10(d.s) === 0n;

/** Billable lines a summary supplies: METER_DRILLED x metres, WORK_TIME x work hours, RIG_MOVE x pack-move value (whole moves only). STANDBY has no source field. */
export function summaryBillable(s: SummaryMeasures, contract: ContractTerms, rates: readonly RateLine[], dayRateAlreadyTaken = false): SummaryBillable {
  return summaryBillableLines(s, contract, rates, dayRateAlreadyTaken);
}

function summaryBillableLines(s: SummaryMeasures, contract: ContractTerms, rates: readonly RateLine[], dayRateAlreadyTaken: boolean): SummaryBillable {
  const inForce = new Map(ratesInForce(rates, s.isoDate, contract.projectStart).map((r) => [r.itemCode, r]));
  const move = toDec(s.packMoves);
  const moveWhole = isWhole(move);
  const derived = [
    { itemCode: "METER_DRILLED", unit: "m", quantity: toDec(s.metres) },
    { itemCode: "WORK_TIME", unit: "hr", quantity: toDec(s.workHours) },
    // RIG_MOVE: the only move data a summary has is the "pack move set" number; it counts as moves only when it is whole (a fraction is hours or a typo: review).
    { itemCode: "RIG_MOVE", unit: "move", quantity: moveWhole ? move : { n: 0n, s: 0 } }
  ].filter((l) => positive(l.quantity));
  const review: Pick<SummaryBillable, "missingSource" | "notWhole"> = {
    ...(inForce.has("STANDBY") ? { missingSource: ["STANDBY"] } : {}),
    ...(inForce.has("RIG_MOVE") && positive(move) && !moveWhole ? { notWhole: ["RIG_MOVE"] } : {})
  };
  const r = pricedLines(s, contract, derived, inForce, dayRateAlreadyTaken);
  return { ...r, ...review };
}

function pricedLines(s: SummaryMeasures, contract: ContractTerms, derived: Array<{ itemCode: string; unit: string; quantity: Dec }>, inForce: Map<string, RateLine>, dayRateAlreadyTaken: boolean): SummaryBillable {
  const withRate = derived.filter((l) => inForce.has(l.itemCode));
  const unmatched = derived.filter((l) => !inForce.has(l.itemCode)).map((l) => l.itemCode);
  // Sentinel SF: a line in force whose rate is held (non-USD, no booked FX rate) leaves the summary unpriced (NONE, re-priceable once the
  // rate is booked). It never falls back to the contract rate and never bills the other lines alone.
  const held = withRate.filter((l) => inForce.get(l.itemCode)!.held).map((l) => l.itemCode);
  if (held.length > 0) return { amount: "0.00", basis: "NONE", unmatched, unitMismatch: [], held };
  if (withRate.length > 0) {
    const unitMismatch = withRate.filter((l) => canonicalUnit(inForce.get(l.itemCode)!.unit) !== l.unit).map((l) => l.itemCode);
    let total: Dec = { n: 0n, s: 0 };
    for (const l of withRate) if (!unitMismatch.includes(l.itemCode)) total = addDec(total, mulDec(l.quantity, toDec(inForce.get(l.itemCode)!.unitRate)));
    return { amount: decToCents(total), basis: "LINES", unmatched, unitMismatch };
  }
  if (contract.contractType === "PER_METER") {
    const amount = decToCents(mulDec(toDec(s.metres), toDec(contract.contractRatePerM)));
    return { amount, basis: amount !== "0.00" ? "PER_METER" : "NONE", unmatched, unitMismatch: [] };
  }
  if (contract.contractType === "DAY_RATE") {
    if (dayRateAlreadyTaken || !(contract.contractDayRate > 0)) return { amount: "0.00", basis: dayRateAlreadyTaken ? "DAY_RATE" : "NONE", unmatched, unitMismatch: [] };
    return { amount: decToCents(toDec(contract.contractDayRate)), basis: "DAY_RATE", unmatched, unitMismatch: [] };
  }
  return { amount: "0.00", basis: "LUMP_SUM", unmatched, unitMismatch: [] };
}
