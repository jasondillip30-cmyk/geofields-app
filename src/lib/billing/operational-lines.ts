// Post-launch: pack / move / set-up hours and standby hours are billed AUTOMATICALLY from the daily drilling report (not from a line the client may or may not send).
// Pure: no database. Reuses the pricing helpers of report-billable.ts / summary-billable.ts (ratesInForce, canonicalUnit, exact BigInt money, half-up cents).
//
// Rules (docs/billing-setup-standby.md):
// - setupHours  -> item code SETUP_HOURS (unit hour; PACK_MOVE_SET is accepted as an older name); standbyHours -> STANDBY_HOURS (unit hour; STANDBY is accepted as an older name). Quantity = the report's own hours, rate = that project's rate in force on the report date.
// - The server owns these two lines whenever the report has hours for them: a client-sent or stored line of that code family is replaced by one rebuilt from the report's hours, so the hours and
//   the bill cannot disagree. With 0 hours a line of the family stays as sent (an API caller billing an explicit STANDBY line keeps today's behaviour).
// - Hours > 0 and NO rate in force on the report date (no line for the code, a line that starts later or ended earlier, an inactive line) is a REVIEW: the code is listed in `noRate`,
//   it adds nothing to the amount, and it is never priced from another date's rate or from the contract rate. It is never a silent 0.
// - Everything else is as for every other line: held (non-USD, no FX) rate = the whole report stays unpriced, unit mismatch = review and adds 0, exact half-up cents.
import { parseHoursField } from "./hours-input";
import { addDec, decToCents, normalizeItemCode, ratesInForce, toDec, type RateLine } from "./summary-billable";
import { isoDay, priceReportBillable, type ReportBillable, type ReportLine, type ReportRateRow } from "./report-billable";

/** Hour-based operational lines. The first code is the canonical one (used when no rate is in force, so the REVIEW names it); the others are accepted aliases a project may already use. */
export const OPERATIONAL_FAMILIES = {
  setup: { codes: ["SETUP_HOURS", "PACK_MOVE_SET"], unit: "hour" },
  standby: { codes: ["STANDBY_HOURS", "STANDBY"], unit: "hour" }
} as const;
export type OperationalKind = keyof typeof OPERATIONAL_FAMILIES;
export type OperationalHours = { setupHours?: unknown; standbyHours?: unknown };
const FAMILY_HOURS_KEY: Record<OperationalKind, keyof OperationalHours> = { setup: "setupHours", standby: "standbyHours" };
export function positiveHours(value: unknown): number {
  const n = Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
}
/**
 * True for a line the SERVER derives from the report's hours: its code is in a family whose hours are > 0. Such a line sent by a client (or stored earlier) is replaced by the
 * derived one, so the hours and the bill cannot disagree. With 0 hours a line of the family stays as sent (an API caller that bills an explicit STANDBY line, unchanged behaviour).
 */
export function isDerivedOperationalLine(itemCode: string, hours: OperationalHours): boolean {
  const code = normalizeItemCode(itemCode);
  return (Object.keys(OPERATIONAL_FAMILIES) as OperationalKind[]).some((kind) => (OPERATIONAL_FAMILIES[kind].codes as readonly string[]).includes(code) && positiveHours(hours[FAMILY_HOURS_KEY[kind]]) > 0);
}
/** Per-move line codes (RIG_MOVES is what the guided form calls the line). F-SS1: with a SETUP_HOURS rate in force these are not billed, exactly as on the summary path. */
const PER_MOVE_CODES: readonly string[] = ["RIG_MOVE", "RIG_MOVES"];
export const isPerMoveLine = (itemCode: string) => PER_MOVE_CODES.includes(normalizeItemCode(itemCode));

type ActiveRate = Pick<ReportRateRow, "itemCode" | "effectiveFrom" | "effectiveTo"> & { unit: string; unitRate: number; isActive?: boolean };

/** Is a set-up-hours rate (SETUP_HOURS, or the older PACK_MOVE_SET) in force on the report date? Any unit: a wrong-unit hour rate is a REVIEW, and the move still must not bill twice. */
export function setupHoursRateInForce(rates: readonly ActiveRate[] | null | undefined, reportDate: Date | string, projectStart: Date | string): boolean {
  const date = isoDay(reportDate), start = isoDay(projectStart);
  const rateLines: RateLine[] = (rates ?? []).filter((r) => r.isActive !== false).map((r) => ({
    itemCode: r.itemCode, unit: r.unit, unitRate: r.unitRate,
    effectiveFrom: r.effectiveFrom ? isoDay(r.effectiveFrom) : null, effectiveTo: r.effectiveTo ? isoDay(r.effectiveTo) : null
  }));
  const codes: readonly string[] = OPERATIONAL_FAMILIES.setup.codes;
  return ratesInForce(rateLines, date, start).some((r) => codes.includes(normalizeItemCode(r.itemCode)));
}
export const withoutDerivedOperationalLines = <T extends { itemCode: string }>(lines: readonly T[], hours: OperationalHours): T[] => lines.filter((line) => !isDerivedOperationalLine(line.itemCode, hours));

/** The lines the report's hours produce and the codes that need review. `lines` has only hours with a rate in force; `review` is every code with hours but no rate in force on the date. */
export function deriveOperationalLines(input: {
  reportDate: Date | string;
  projectStart: Date | string;
  rates: readonly ActiveRate[] | null | undefined;
  hours: OperationalHours;
}): { lines: ReportLine[]; review: string[] } {
  const date = isoDay(input.reportDate), start = isoDay(input.projectStart);
  const rateLines: RateLine[] = (input.rates ?? []).filter((r) => r.isActive !== false).map((r) => ({
    itemCode: r.itemCode, unit: r.unit, unitRate: r.unitRate,
    effectiveFrom: r.effectiveFrom ? isoDay(r.effectiveFrom) : null, effectiveTo: r.effectiveTo ? isoDay(r.effectiveTo) : null
  }));
  const inForce = new Map(ratesInForce(rateLines, date, start).map((r) => [normalizeItemCode(r.itemCode), r]));
  const lines: ReportLine[] = [], review: string[] = [];
  for (const [kind, quantity] of [["setup", positiveHours(input.hours.setupHours)], ["standby", positiveHours(input.hours.standbyHours)]] as const) {
    if (quantity <= 0) continue;
    const family = OPERATIONAL_FAMILIES[kind];
    const code = family.codes.find((c) => inForce.has(c));
    if (!code) { review.push(family.codes[0]); continue; }
    // The line's unit is HOURS whatever the rate says, so a rate in another unit (per day, per move...) is a unit-mismatch REVIEW, never priced as hours.
    lines.push({ itemCode: code, unit: family.unit, quantity });
  }
  return { lines, review };
}

export type OperationalPricing = ReportBillable & {
  /** F-SS7: ["RIG_MOVE"] when a move was recorded but nothing bills it (a SETUP_HOURS rate is in force and the report has no set-up hours): a REVIEW, never a silent 0. */
  moveUnbilled: string[];
  /** The lines to store on the report: the client's other lines plus the derived hour lines (client-sent lines of the two families are replaced). */
  lines: ReportLine[];
};

/**
 * priceReportBillable plus the automatic hour lines. `lines` are the client's (or stored) lines; operational ones are replaced by the derived ones.
 * When no other line is present the legacy contract fallback (metres x contract rate) still applies to the metres, and the hour lines are added on top, so a report
 * with standby hours is never priced WORSE than the same report without them.
 */
export function priceReportWithOperationalHours(input: {
  reportDate: Date | string;
  projectStart: Date | string;
  lines: readonly ReportLine[] | null | undefined;
  rates: readonly ReportRateRow[] | null | undefined;
  metres: number;
  contractRatePerM: number;
  hours: OperationalHours;
  /** The report's own rig-move count (optional): a move recorded with no per-move line also counts for F-SS7. */
  rigMoves?: number;
}): OperationalPricing {
  const priced = priceOperational(input);
  return { ...priced, moveUnbilled: moveUnbilledFlag(input) };
}

/** F-SS7: a rig move is recorded (a per-move line with quantity > 0, or the report's rigMoves) while a SETUP_HOURS rate is in force and the report has NO set-up hours: nothing bills the move. */
function moveUnbilledFlag(input: { reportDate: Date | string; projectStart: Date | string; lines: readonly ReportLine[] | null | undefined; rates: readonly ReportRateRow[] | null | undefined; hours: OperationalHours; rigMoves?: number }): string[] {
  if (positiveHours(input.hours.setupHours) > 0) return [];
  if (!setupHoursRateInForce(input.rates as readonly ActiveRate[] | null | undefined, input.reportDate, input.projectStart)) return [];
  const moveLine = (input.lines ?? []).some((line) => isPerMoveLine(line.itemCode) && Number(line.quantity) > 0);
  return moveLine || Number(input.rigMoves ?? 0) > 0 ? ["RIG_MOVE"] : [];
}

function priceOperational(input: {
  reportDate: Date | string;
  projectStart: Date | string;
  lines: readonly ReportLine[] | null | undefined;
  rates: readonly ReportRateRow[] | null | undefined;
  metres: number;
  contractRatePerM: number;
  hours: OperationalHours;
}): ReportBillable & { lines: ReportLine[] } {
  // F-SS1 (Scout): a crew can fill both "rig moves" and "set-up hours" for the same move. With a SETUP_HOURS rate in force the per-move line is not billed (the summary path's rule), so nothing bills twice.
  const hoursRule = setupHoursRateInForce(input.rates as readonly ActiveRate[] | null | undefined, input.reportDate, input.projectStart);
  const others = withoutDerivedOperationalLines(input.lines ?? [], input.hours).filter((line) => !(hoursRule && isPerMoveLine(line.itemCode)));
  const op = deriveOperationalLines({ reportDate: input.reportDate, projectStart: input.projectStart, rates: input.rates as readonly ActiveRate[] | null | undefined, hours: input.hours });
  const lines = [...others, ...op.lines];
  const base = { reportDate: input.reportDate, projectStart: input.projectStart, rates: input.rates, metres: input.metres, contractRatePerM: input.contractRatePerM };
  const withReview = (p: ReportBillable): ReportBillable => (p.beforeProjectStart ? p : { ...p, noRate: [...new Set([...p.noRate, ...op.review])] });

  if (others.length > 0 || op.lines.length === 0) return { ...withReview(priceReportBillable({ ...base, lines })), lines };

  // No other line: contract-fallback metres + the hour lines.
  const fallback = priceReportBillable({ ...base, lines: [] });
  const hoursOnly = priceReportBillable({ ...base, lines: op.lines });
  if (hoursOnly.beforeProjectStart) return { ...withReview(hoursOnly), lines };
  if (hoursOnly.held.length > 0) return { ...withReview({ ...hoursOnly, amount: "0.00", basis: "NONE" }), lines };
  const amount = decToCents(addDec(toDec(fallback.amount), toDec(hoursOnly.amount)));
  return { ...withReview({ ...hoursOnly, amount, basis: "LINES" }), lines };
}

/** The flags worth keeping on the report (null = nothing to review). */
export function reviewFlagsToStore(flags: { noRate: string[]; unitMismatch: string[]; held: string[]; moveUnbilled?: string[]; beforeProjectStart?: true }) {
  return flags.noRate.length + flags.unitMismatch.length + flags.held.length + (flags.moveUnbilled?.length ?? 0) > 0 || flags.beforeProjectStart ? flags : null;
}

/** Set-up hours from a request body (F-SS4: absent = `fallback`, blank = 0, negative or not a number = an error; see hours-input.ts). */
export function parseSetupHours(raw: unknown, fallback: number): { value: number; error: string | null } {
  return parseHoursField(raw, fallback, "Set-up hours");
}
/** Standby hours from a request body (F-SS4/F-SS6): the same rule as set-up hours. Absent = `fallback` (0 on a POST, as before). */
export function parseStandbyHours(raw: unknown, fallback = 0): { value: number; error: string | null } {
  return parseHoursField(raw, fallback, "Standby hours");
}

/**
 * F-SS2 (Scout): the older spellings of the two hour items (STANDBY, PACK_MOVE_SET, stand-by, SET_UP_HOURS ...) are NOT accepted when a rate is IMPORTED any more: pricing
 * would silently ignore them next to STANDBY_HOURS / SETUP_HOURS, so the operator would think a rate was loaded that never prices. Returns the message to show, or null
 * when the code is fine. Existing lines on a project with an older name still price (see OPERATIONAL_FAMILIES); this only stops new ones from being written.
 */
export function legacyOperationalCodeHint(rawCode: string): string | null {
  const code = String(rawCode ?? "").trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "");
  const key = code.replace(/_/g, "");
  if (code === "SETUP_HOURS" || code === "STANDBY_HOURS") return null;
  if (/^STANDBY(HOURS|HRS|TIME)?$/.test(key)) return `item_code ${code} is a retired name: use STANDBY_HOURS (unit hour) for standby time.`;
  if (/^(PACK(AND)?MOVE(AND)?SET(UP)?|PACKMOVE|SETUP)(HOURS|HRS|TIME)?$/.test(key)) return `item_code ${code} is a retired name: use SETUP_HOURS (unit hour) for pack / move / set-up time.`;
  return null;
}
