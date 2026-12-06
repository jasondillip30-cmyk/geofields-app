// Wave 2 billing M2 (dec4 spec §2): turn the Admin-reviewed rates sheet into a plan. Pure: no database. Insert-only.
//
// Rules (docs/billing-rates-import.md):
// - A row names an EXISTING project (never created here). Unknown or ambiguous project = ERROR (blocks the sheet, no sign-off code).
// - rate row -> one ProjectBillingRateItem: item code, label, unit, rate, currency, effectiveFrom (blank = NULL = project start), effectiveTo, depth band.
// - contract row -> Project.contractType / contractRatePerM / contractDayRate / contractLumpSumValue (+ estimatedMeters / estimatedDays when given).
//   Written ONLY when the project's contract is still unset (all four money/estimate fields 0); equal to what is stored = exists; anything else = differs
//   (REVIEW line, not written: replacing stored terms is the audited-replace step, not this import).
// - Unit is validated (known list; an unknown unit is an ERROR; a known unit that is not the item code's built-in unit is a REVIEW row, not written).
// - Currency is validated (known list). USD is stored as is. A non-USD amount is stored with its original amount and currency, converted to USD with the FxRate
//   the lookup returns for the effective date; with no rate it is WITHHELD (REVIEW, not written; a later run writes it once the rate is booked).
// - Dated rate history (migration 20261204180000): a code may have several lines, one per start date (blank start = the project start date). A line
//   whose start date is NEW for that code is added (it supersedes the earlier one from that date; nothing stored is changed). A line on a start date the
//   code already has: same values = exists (no-op), different values = differs (REVIEW, never written; replacing a stored line is the audited-replace step).
//   A stored line that is INACTIVE is never the current line: a row on its start date is REVIEW (what "inactive"), not a no-op, and it is never reactivated here.
//   Inside the sheet, two rows for one code and start date must match (an exact repeat is a duplicate, a different one is an ERROR).
// - No invoice, subscription, payment, revenue, client or project row is ever planned.
import { createHash } from "node:crypto";
import { canonicalUnit, toDec } from "../../../src/lib/billing/summary-billable";
import { legacyOperationalCodeHint } from "../../../src/lib/billing/operational-lines";
import { BILLABLE_ITEM_TEMPLATES } from "../../../src/app/projects/setup/project-setup-types";
import { labelKey, normalizeLabel, parseIsoDate, validateName } from "../seed-master/text";
import type { ContractValues, Existing, FxQuote, RateRow, RateSheet } from "./types";

export const ACTIONS = ["add", "skip", "hold", "review"] as const;
export const CURRENCIES = new Set(["USD", "TZS", "EUR", "GBP", "ZAR", "KES", "UGX", "AUD", "CAD", "CHF", "ZMW", "MWK", "RWF", "BWP", "NAD", "MZN", "AED"]);
const STORED_UNIT: Record<string, string> = { m: "meter", hr: "hour", move: "move", each: "each", run: "run", shot: "shot", ori: "ori", day: "day" };
const EXTRA_UNITS: Record<string, string> = { ea: "each", runs: "run", shots: "shot", oris: "ori", days: "day" };
export const FIRST_DATE = "1990-01-01";
export const LAST_DATE = "2100-12-31";
const MAX_RATE = 10_000_000;

export function rateUnit(text: string): { canon: string; stored: string } | null {
  const c0 = canonicalUnit(normalizeLabel(text));
  const canon = EXTRA_UNITS[c0] ?? c0;
  return canon in STORED_UNIT ? { canon, stored: STORED_UNIT[canon] } : null;
}
export function templateFor(code: string) {
  return BILLABLE_ITEM_TEMPLATES.find((t) => t.itemCode === code) ?? BILLABLE_ITEM_TEMPLATES.find((t) => t.allowMultiple && code.startsWith(`${t.itemCode}_`)) ?? null;
}
const normCode = (value: string) => value.trim().toUpperCase().replace(/[^A-Z0-9_]/g, "_").replace(/_+/g, "_").replace(/^_+|_+$/g, "");

// ---- exact decimals (no float arithmetic) ----
const POW = (k: number) => 10n ** BigInt(k);
/** A plain decimal in NORMAL form (F-M2): thousands commas removed, trailing fractional zeros dropped, so 70, 70.0 and 70.00 are one value and compare equal as text too. At most maxDp decimals AS WRITTEN (trailing zeros beyond maxDp are refused, not silently dropped). */
export function parseDecimal(text: string, maxDp = 6): string | null {
  const t = text.trim();
  if (!t) return null;
  const clean = /^\d{1,3}(,\d{3})+(\.\d+)?$/.test(t) ? t.replace(/,/g, "") : t;
  const m = /^(\d+)(?:\.(\d+))?$/.exec(clean);
  if (!m) return null;
  const whole = m[1].replace(/^0+(?=\d)/, "");
  // The limit applies to what was TYPED: 1.1234560 has 7 decimals and is refused (the message says "up to 6"); only then are trailing zeros dropped (70.00 -> 70).
  if ((m[2] ?? "").length > maxDp) return null;
  const frac = (m[2] ?? "").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole;
}
export const decEq = (a: string | number, b: string | number) => { const x = toDec(a), y = toDec(b); return x.n * POW(y.s) === y.n * POW(x.s); };
const isZero = (a: string | number) => toDec(a).n === 0n;
const fmt = (n: bigint, dp: number) => { const t = n.toString().padStart(dp + 1, "0"); const s = dp ? `${t.slice(0, -dp)}.${t.slice(-dp)}` : t; return s.includes(".") ? s.replace(/0+$/, "").replace(/\.$/, "") : s; };
/** original / fxRate (units of currency per USD), ROUND_HALF_UP to dp decimals, exact. null when the rate is not positive. */
export function convertToUsd(original: string, fxRate: string, dp: number): string | null {
  const o = toDec(original), f = toDec(fxRate);
  if (f.n <= 0n) return null;
  const num = o.n * POW(f.s + dp), den = f.n * POW(o.s);
  return fmt((num * 2n + den) / (2n * den), dp);
}

export type PlannedRate = {
  row: string; projectId: string; itemCode: string; label: string; unit: string; unitRate: string; effectiveFrom: string | null; effectiveTo: string | null;
  stage: string | null; depthFrom: string | null; depthTo: string | null; sortOrder: number;
  originalAmount: string; originalCurrency: string; fxRate: string | null; fxRateDate: string | null; fxSource: string | null;
};
export type PlannedContract = { row: string; projectId: string; before: ContractValues; after: ContractValues };
/** Shared by the dry run (row error) and the apply (safety stop) so both refuse in the same words. */
export const CONTRACT_STEP_MESSAGE = "a second dated line for an item code needs the rate-history contract step (20261204180000_wave2_rate_history, applied by scripts/migrate-contract.ts after this code is live). Nothing was written.";

export type RatePlan = {
  /** True when a row needs the rate-history contract step and the database has not had it yet. */
  needsContractStep: boolean;
  toAddRates: PlannedRate[]; contractSets: PlannedContract[];
  exists: string[]; duplicates: string[]; skipped: string[]; held: string[];
  differs: Array<{ row: string; what: "rate" | "contract" | "inactive"; itemCode?: string }>;
  heldFx: Array<{ row: string; itemCode?: string }>;
  unitReview: Array<{ row: string; itemCode: string }>;
  errors: Array<{ row: string; message: string }>;
  perProject: Map<string, { rates: number; contract: boolean }>;
};

const validIso = (v: string) => parseIsoDate(v) !== null && v >= FIRST_DATE && v <= LAST_DATE;

export function buildRatePlan(sheet: RateSheet, existing: Existing): RatePlan {
  const plan: RatePlan = { needsContractStep: false, toAddRates: [], contractSets: [], exists: [], duplicates: [], skipped: [], held: [], differs: [], heldFx: [], unitReview: [], errors: [], perProject: new Map() };
  const err = (row: string, message: string) => plan.errors.push({ row, message });
  const seenIds = new Set<string>();
  const seenRate = new Map<string, string>();
  const seenContract = new Map<string, string>();
  const bump = (projectId: string, f: "rates" | "contract") => {
    const p = plan.perProject.get(projectId) ?? { rates: 0, contract: false };
    if (f === "rates") p.rates += 1; else p.contract = true;
    plan.perProject.set(projectId, p);
  };

  for (const r of sheet.rows) {
    if (!/^r\d{4,}$/.test(r.row)) { err(r.row || "?", "row id must look like r0001"); continue; }
    if (seenIds.has(r.row)) { err(r.row, "row id appears twice"); continue; }
    seenIds.add(r.row);
    if (!(ACTIONS as readonly string[]).includes(r.action)) { err(r.row, `action must be one of ${ACTIONS.join(", ")}`); continue; }
    if (r.action === "skip") { plan.skipped.push(r.row); continue; }
    if (r.action === "hold") { plan.held.push(r.row); continue; }
    if (r.action === "review") { err(r.row, "action is still 'review': decide add, skip or hold"); continue; }
    if (r.kind !== "contract" && r.kind !== "rate") { err(r.row, "kind must be contract or rate"); continue; }

    // project: must exist; never created here
    if (!r.project) { err(r.row, "project is empty: fill the project column"); continue; }
    let hits = existing.projects.filter((p) => labelKey(p.name) === labelKey(r.project));
    if (hits.length > 1 && r.client) hits = hits.filter((p) => labelKey(p.clientName) === labelKey(r.client));
    if (hits.length === 0) { err(r.row, "project not found in this company: this import never creates projects or clients (create it with the master-data seed first, or set action skip/hold)"); continue; }
    if (hits.length > 1) { err(r.row, "more than one project has this name: fill the client column"); continue; }
    const project = hits[0];

    const currency = (r.currency || "USD").trim().toUpperCase();
    if (!CURRENCIES.has(currency)) { err(r.row, `currency is not a known code (${[...CURRENCIES].join(", ")})`); continue; }

    if (r.kind === "contract") planContract(r, project, currency);
    else planRate(r, project, currency);
  }
  return plan;

  function fxFor(currency: string, isoDate: string): FxQuote | null {
    const q = existing.fx?.(currency, isoDate) ?? null;
    return q && validIso(q.rateDate) && !isZero(q.rate) && toDec(q.rate).n > 0n ? q : null;
  }

  function planContract(r: RateRow, project: Existing["projects"][number], currency: string) {
    if (r.itemCode || r.unit || r.rate || r.effectiveFrom || r.effectiveTo || r.stage || r.depthFrom || r.depthTo) { err(r.row, "a contract row must leave the rate-line columns empty (use a separate rate row)"); return; }
    const type = ({ "per metre": "PER_METER", "per meter": "PER_METER", per_meter: "PER_METER", "day rate": "DAY_RATE", day_rate: "DAY_RATE", "lump sum": "LUMP_SUM", lump_sum: "LUMP_SUM" } as Record<string, ContractValues["type"]>)[labelKey(r.contractType)];
    if (!type) { err(r.row, "contract_type must be Per metre, Day rate or Lump sum"); return; }
    const money = (text: string, what: string) => { if (!text.trim()) return "0"; const d = parseDecimal(text, 6); if (d === null || toDec(d).n > BigInt(MAX_RATE) * POW(toDec(d).s)) { err(r.row, `${what} is not a valid amount`); return null; } return d; };
    const est = (text: string, what: string) => { if (!text.trim()) return ""; const d = parseDecimal(text, 2); if (d === null) { err(r.row, `${what} is not a valid number`); return null; } return d; };
    const e0 = plan.errors.length;
    const per = money(r.ratePerM, "rate_per_m"), day = money(r.dayRate, "day_rate"), lump = money(r.lumpSum, "lump_sum");
    const em = est(r.estMetres, "est_metres"), ed = est(r.estDays, "est_days");
    if (plan.errors.length > e0 || per === null || day === null || lump === null || em === null || ed === null) return;
    const need = type === "PER_METER" ? per : type === "DAY_RATE" ? day : lump;
    if (isZero(need)) { err(r.row, `${type === "PER_METER" ? "rate_per_m" : type === "DAY_RATE" ? "day_rate" : "lump_sum"} is required for this contract type and must be above 0`); return; }
    if ((type !== "PER_METER" && !isZero(per)) || (type !== "DAY_RATE" && !isZero(day)) || (type !== "LUMP_SUM" && !isZero(lump))) { err(r.row, "only the rate for the contract type may be filled; leave the other rates empty or 0"); return; }
    let amounts = { per, day, lump };
    if (currency !== "USD") {
      const quote = fxFor(currency, project.startDate);
      if (!quote) { plan.heldFx.push({ row: r.row }); return; }
      const c = (v: string) => (isZero(v) ? "0" : convertToUsd(v, quote.rate, 4)!);
      amounts = { per: c(per), day: c(day), lump: c(lump) };
    }
    const after: ContractValues = { type, ratePerM: amounts.per, dayRate: amounts.day, lumpSum: amounts.lump, estMetres: em, estDays: ed };
    const sig = JSON.stringify(after);
    const prior = seenContract.get(project.id);
    if (prior !== undefined) { if (prior === sig) plan.duplicates.push(r.row); else err(r.row, "two different contract rows for one project"); return; }
    seenContract.set(project.id, sig);
    const cur = project.contract;
    const same = cur.type === type && decEq(cur.ratePerM, after.ratePerM) && decEq(cur.dayRate, after.dayRate) && decEq(cur.lumpSum, after.lumpSum) && (em === "" || decEq(cur.estMetres, em)) && (ed === "" || decEq(cur.estDays, ed));
    if (same) { plan.exists.push(r.row); return; }
    const unset = isZero(cur.ratePerM) && isZero(cur.dayRate) && isZero(cur.lumpSum) && isZero(cur.estMetres) && isZero(cur.estDays);
    if (!unset) { plan.differs.push({ row: r.row, what: "contract" }); return; }
    plan.contractSets.push({ row: r.row, projectId: project.id, before: cur, after });
    bump(project.id, "contract");
  }

  function planRate(r: RateRow, project: Existing["projects"][number], currency: string) {
    if (r.contractType || r.ratePerM || r.dayRate || r.lumpSum || r.estMetres || r.estDays) { err(r.row, "a rate row must leave the contract columns empty (use a separate contract row)"); return; }
    const itemCode = normCode(r.itemCode);
    if (!itemCode || itemCode.length > 60) { err(r.row, "item_code is empty or too long"); return; }
    const legacyHint = legacyOperationalCodeHint(itemCode); // F-SS2: STANDBY / PACK_MOVE_SET and variants are refused, nothing written
    if (legacyHint) { err(r.row, legacyHint); return; }
    const tpl = templateFor(itemCode);
    const label = normalizeLabel(r.label) || tpl?.label || "";
    const labelProblem = validateName(label, 80);
    if (labelProblem) { err(r.row, `label ${labelProblem}`); return; }
    const unit = rateUnit(r.unit);
    if (!unit) { err(r.row, "unit is not one of: meter (m), hour (hr), move, each, run, shot, ori, day"); return; }
    const rate = parseDecimal(r.rate, 6);
    if (rate === null || isZero(rate) || toDec(rate).n > BigInt(MAX_RATE) * POW(toDec(rate).s)) { err(r.row, "rate must be a number above 0 (up to 6 decimals)"); return; }
    const from = r.effectiveFrom.trim() || null;
    const to = r.effectiveTo.trim() || null;
    if (from && !validIso(from)) { err(r.row, `effective_from must be a real date YYYY-MM-DD between ${FIRST_DATE} and ${LAST_DATE} (blank = from project start)`); return; }
    if (to && !validIso(to)) { err(r.row, "effective_to must be a real date YYYY-MM-DD (blank = open ended)"); return; }
    if (to && to < (from ?? project.startDate)) { err(r.row, "effective_to is before the start of the line"); return; }
    let stage: string | null = null, dFrom: string | null = null, dTo: string | null = null;
    if (r.depthFrom.trim() || r.depthTo.trim() || r.stage.trim()) {
      if (unit.canon !== "m") { err(r.row, "stage and depth band apply to meter lines only"); return; }
      const a = parseDecimal(r.depthFrom, 2), b = parseDecimal(r.depthTo, 2);
      if (a === null || b === null) { err(r.row, "depth_from and depth_to must both be numbers (metres, up to 2 decimals)"); return; }
      if (toDec(b).n * POW(toDec(a).s) <= toDec(a).n * POW(toDec(b).s)) { err(r.row, "depth_to must be greater than depth_from"); return; }
      dFrom = a; dTo = b; stage = normalizeLabel(r.stage) || null;
    }
    const sig = [unit.canon, rate, currency, from ?? "", to ?? "", dFrom ?? "", dTo ?? ""].join("|");
    // The start date that identifies the line: a blank start is the project start date (so blank and an explicit project-start date are the same line).
    const fromKey = from ?? project.startDate;
    const key = `${project.id}\u0000${itemCode}\u0000${fromKey}`;
    const prior = seenRate.get(key);
    if (prior !== undefined) {
      if (prior === sig) plan.duplicates.push(r.row);
      else err(r.row, "this project already has a different line for this item code and start date in the sheet; give it its own effective_from or make the two rows identical");
      return;
    }
    seenRate.set(key, sig);
    if (tpl && rateUnit(tpl.unit)!.canon !== unit.canon) { plan.unitReview.push({ row: r.row, itemCode }); return; }

    // Only a stored line on the SAME start date is compared; a new start date for the code is a new history line and falls through to the insert.
    const stored = existing.rates.filter((x) => x.projectId === project.id && x.itemCode === itemCode && (x.effectiveFrom ?? project.startDate) === fromKey);
    // A code whose stored lines are ALL inactive (removed or archived in project setup) is switched off: its lines price nothing, so ANY sheet row for it (same start date or a
    // new one) is a REVIEW row (differs, what "inactive"): never a no-op, never a reactivation, never a new active line. Restoring the code is a setup action; re-run the import after.
    const codeLines = existing.rates.filter((x) => x.projectId === project.id && x.itemCode === itemCode);
    if (codeLines.length > 0 && codeLines.every((x) => x.isActive === false)) { plan.differs.push({ row: r.row, what: "inactive", itemCode }); return; }
    if (stored.length > 0) {
      const same = stored.filter((x) => x.isActive !== false).some((x) => canonicalUnit(x.unit) === unit.canon && x.effectiveTo === to &&
        (currency === "USD" ? (!x.originalCurrency || x.originalCurrency.toUpperCase() === "USD") && decEq(x.unitRate, rate) : x.originalCurrency?.toUpperCase() === currency && x.originalAmount !== null && decEq(x.originalAmount, rate)));
      if (same) plan.exists.push(r.row); else plan.differs.push({ row: r.row, what: "rate", itemCode });
      return;
    }
    // Before the rate-history contract step (the old (projectId, itemCode) unique is still in place) a code can hold ONE line: a second line is refused here, in the dry run,
    // exactly as the apply refuses it. The row is an ERROR (so it is never "to add" and the sheet gets no sign-off code); needsContractStep makes the apply stop with the same message.
    if (existing.datedLines === false && (codeLines.length > 0 || plan.toAddRates.some((a) => a.projectId === project.id && a.itemCode === itemCode))) {
      plan.needsContractStep = true;
      err(r.row, CONTRACT_STEP_MESSAGE);
      return;
    }
    let unitRate = rate;
    let fx: FxQuote | null = null;
    if (currency !== "USD") {
      fx = fxFor(currency, from ?? project.startDate);
      if (!fx) { plan.heldFx.push({ row: r.row, itemCode }); return; }
      unitRate = convertToUsd(rate, fx.rate, 6)!;
      if (isZero(unitRate)) { err(r.row, "the converted USD rate rounds to 0"); return; }
    }
    plan.toAddRates.push({
      row: r.row, projectId: project.id, itemCode, label, unit: tpl ? tpl.unit : unit.stored, unitRate, effectiveFrom: from, effectiveTo: to, stage, depthFrom: dFrom, depthTo: dTo, sortOrder: tpl?.sortOrder ?? 1000,
      originalAmount: rate, originalCurrency: currency, fxRate: fx?.rate ?? null, fxRateDate: fx?.rateDate ?? null, fxSource: fx?.source ?? null
    });
    bump(project.id, "rates");
  }
}

/** Counts only: no customer text, no amounts. */
export function ratePlanSummary(plan: RatePlan) {
  return {
    ratesToAdd: plan.toAddRates.length, contractsToSet: plan.contractSets.length, alreadyStored: plan.exists.length, duplicateRows: plan.duplicates.length,
    differsFromStored: plan.differs.length, withheldNoFx: plan.heldFx.length, unitReview: plan.unitReview.length, skipped: plan.skipped.length, held: plan.held.length,
    errors: plan.errors.length, projects: plan.perProject.size
  };
}

/** The sign-off code binds the sheet AND what this plan will write (rows, values, converted rates), so a changed database or FX rate invalidates a stale code. */
export function ratesSignOff(sheetSha256: string, plan: RatePlan): string {
  const adds = plan.toAddRates.map((a) => [a.row, a.projectId, a.itemCode, a.label, a.unit, a.unitRate, a.effectiveFrom, a.effectiveTo, a.stage, a.depthFrom, a.depthTo, a.originalAmount, a.originalCurrency, a.fxRate, a.fxRateDate, a.fxSource]).sort((x, y) => String(x[0]).localeCompare(String(y[0])));
  const contracts = plan.contractSets.map((c) => [c.row, c.projectId, c.after]).sort((x, y) => String(x[0]).localeCompare(String(y[0])));
  return createHash("sha256").update("rates-import:v1").update("\u0000").update(sheetSha256).update("\u0000").update(JSON.stringify({ adds, contracts })).digest("hex").slice(0, 12);
}
