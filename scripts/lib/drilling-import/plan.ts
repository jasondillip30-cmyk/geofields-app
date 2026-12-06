// Wave 2 item 3: validate the Admin-edited drilling sheet and decide what to insert. Pure (no database): `existing` is passed in.
// Dec 4 spec §3 (Q3 reversed): a row that matches a stored summary on company + project + date + hole, but differs in a mapped field, is a
// CORRECTION of that row (same id), written by the audited replace path. Matching order: (1) same natural key = unchanged; (2) same
// project + date + hole = correction; if that is ambiguous (two stored rows or two sheet rows for one hole and day, i.e. several intervals) the
// pair must also share from_m, else the row is an error to settle on the sheet; (3) otherwise a new row. A row with no hole can only be
// unchanged or new. Stored rows the file does not mention are listed as "not in file" (counted) and never deleted.
// A row is added only when its action is `add`, every field validates, the project (and optional rig) match exactly one existing record
// of this company, and no summary with the same natural key already exists for that project (re-running a sheet adds nothing).
// naturalKey = first 32 hex of sha256 over date, hole, plod, from, to, metres, hours, pack-move and area (so the same sheet row, or the same row
// exported on two sheets, is one summary; date + hole alone would merge different intervals of one hole).
import crypto from "node:crypto";
import { hasControlChars, labelKey } from "../seed-master/text";
import { fieldDiff, type Correction, type FieldChange } from "../replace/audited-replace";
import { summaryBillable, type BillableBasis } from "../../../src/lib/billing/summary-billable";
import type { DrillSheet, Existing, StoredSummary } from "./types";

export type DrillAdd = {
  row: string; projectId: string; rigId: string | null; workDate: Date; isoDate: string; holeNumber: string | null; plodRef: string | null; areaLocation: string | null;
  fromMeter: string | null; toMeter: string | null; metres: string | null; workHours: string | null; packMoveSet: string | null; naturalKey: string; sourceRef: string;
  /** Billing feed: set by the plan when billing terms are loaded; otherwise the row is stored unpriced (0, basis NULL). */
  billableAmount?: string; billableBasis?: BillableBasis | null;
};
export type DrillBilling = { priced: number; byBasis: Record<string, number>; unitMismatch: Array<{ row: string; itemCode: string }>; heldFx: Array<{ row: string; itemCode: string }>; missingSource: Array<{ row: string; itemCode: string }>; notWhole: Array<{ row: string; itemCode: string }>; missingRate: Array<{ row: string; itemCode: string }>; noRateLines: number };
export type DrillPlan = {
  errors: Array<{ row: string; message: string }>;
  toAdd: DrillAdd[];
  exists: string[];
  duplicates: Array<{ row: string; of: string }>;
  skipped: string[];
  held: string[];
  perProject: Map<string, number>;
  corrections: Correction[];
  /** For each correction: the new values to write (same id). */
  replacements: Map<string, DrillAdd>;
  /** Stored summaries of the file's projects, inside the file's date range, that no row matched. Counted; never deleted. */
  notInFile: number;
  /** Billing feed counts (dec4 §2); null when billing terms were not loaded. Amounts are never printed. */
  billing: DrillBilling | null;
};

/** Mapped fields a correction may change. Project, date and hole are the match key and never change on a replace. */
export const DRILL_REPLACE_FIELDS = ["rig", "plod_ref", "area", "from_m", "to_m", "metres", "work_hours", "pack_move_set"] as const;
const mapped = (x: { rigId: string | null; plodRef: string | null; areaLocation: string | null; fromMeter: string | null; toMeter: string | null; metres: string | null; workHours: string | null; packMoveSet: string | null }, rigCode: (id: string | null) => string | null) => ({
  rig: rigCode(x.rigId), plod_ref: x.plodRef, area: x.areaLocation, from_m: x.fromMeter, to_m: x.toMeter, metres: x.metres, work_hours: x.workHours, pack_move_set: x.packMoveSet
});

const ROW_ID = /^d\d{1,6}$/;
const MIN_DATE = "1990-01-01";
const MAX_METRES = 10_000;
const MAX_HOURS = 1_000;

function dec(value: string, label: string, max: number, errors: string[]): string | null {
  const t = value.trim().replace(/,/g, "");
  if (!t) return null;
  if (!/^\d+(?:\.\d{1,2})?$/.test(t)) { errors.push(`${label} must be a plain non-negative number with at most 2 decimals`); return null; }
  if (Number(t) > max) { errors.push(`${label} is over ${max}`); return null; }
  return Number(t).toFixed(2);
}
function text(value: string, label: string, max: number, errors: string[]): string | null {
  const t = value.trim();
  if (!t) return null;
  if (t.length > max || hasControlChars(t)) errors.push(`${label} is over ${max} characters or has control characters`);
  return t;
}

export const naturalKeyOf = (parts: Array<string | null>) => crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 32);

export function buildDrillPlan(sheet: DrillSheet, existing: Existing, now: Date = new Date()): DrillPlan {
  const plan: DrillPlan = { errors: [], toAdd: [], exists: [], duplicates: [], skipped: [], held: [], perProject: new Map(), corrections: [], replacements: new Map(), notInFile: 0, billing: null };
  const contentMatched: Array<{ row: string; old: StoredSummary }> = [];
  const stored = existing.stored ?? [];
  const storedByNatural = new Map(stored.map((x) => [`${x.projectId}\u0000${x.naturalKey}`, x]));
  const matchedStored = new Set<string>();
  const pending: DrillAdd[] = [];
  const today = now.toISOString().slice(0, 10);
  const seenIds = new Set<string>();
  const seenKeys = new Map<string, string>();
  const projectsByKey = new Map<string, Existing["projects"]>();
  for (const p of existing.projects) projectsByKey.set(labelKey(p.name), [...(projectsByKey.get(labelKey(p.name)) ?? []), p]);
  const rigsByKey = new Map<string, Existing["rigs"]>();
  for (const r of existing.rigs) rigsByKey.set(labelKey(r.rigCode), [...(rigsByKey.get(labelKey(r.rigCode)) ?? []), r]);

  for (const r of sheet.rows) {
    const id = r.row;
    const fail = (message: string) => plan.errors.push({ row: id || "?", message });
    if (!ROW_ID.test(id)) { fail("row id must look like d0001"); continue; }
    if (seenIds.has(id)) { fail("duplicate row id"); continue; }
    seenIds.add(id);
    if (r.action === "skip") { plan.skipped.push(id); continue; }
    if (r.action === "hold") { plan.held.push(id); continue; }
    if (r.action === "review") { fail("action is still `review`: choose add, skip or hold"); continue; }
    if (r.action !== "add") { fail("action must be add, skip, hold or review"); continue; }

    const errs: string[] = [];
    const isoDate = r.date.trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate) || new Date(isoDate + "T00:00:00Z").toISOString().slice(0, 10) !== isoDate) errs.push("date must be a real date, YYYY-MM-DD");
    else if (isoDate < MIN_DATE || isoDate > today) errs.push(`date must be between ${MIN_DATE} and today`);
    const fromM = dec(r.fromM, "from_m", MAX_METRES, errs);
    const toM = dec(r.toM, "to_m", MAX_METRES, errs);
    const metres = dec(r.metres, "metres", MAX_METRES, errs);
    const hours = dec(r.hours, "work_hours", MAX_HOURS, errs);
    const packMove = dec(r.packMove, "pack_move_set", MAX_HOURS, errs);
    if (fromM !== null && toM !== null && Number(toM) < Number(fromM)) errs.push("to_m is less than from_m");
    const hole = text(r.hole, "hole_no", 60, errs);
    const plod = text(r.plod, "plod_ref", 60, errs);
    const area = text(r.area, "area", 200, errs);
    if (!hole && !plod && fromM === null && toM === null && metres === null && hours === null && packMove === null) errs.push("nothing to record: give a hole, metres, hours, from/to or pack move");

    let projectId = "";
    if (!r.project.trim()) errs.push("project is required");
    else {
      let hits = projectsByKey.get(labelKey(r.project)) ?? [];
      if (hits.length > 1 && r.client.trim()) hits = hits.filter((p) => labelKey(p.clientName) === labelKey(r.client));
      if (hits.length === 0) errs.push("project not found in this company (create it first with the master-data seed, or fix the name)");
      else if (hits.length > 1) errs.push("more than one project has this name: fill the client column to pick one");
      else {
        projectId = hits[0].id;
        if (r.client.trim() && labelKey(hits[0].clientName) !== labelKey(r.client)) errs.push("the client column does not match the project's client");
      }
    }
    let rigId: string | null = null;
    if (r.rig.trim()) {
      const hits = rigsByKey.get(labelKey(r.rig)) ?? [];
      if (hits.length !== 1) errs.push(hits.length === 0 ? "rig code not found in this company (rigs are never created here)" : "more than one rig has this code");
      else rigId = hits[0].id;
    }
    if (errs.length) { for (const m of errs) fail(m); continue; }

    const naturalKey = naturalKeyOf([isoDate, hole, plod, fromM, toM, metres, hours, packMove, area]);
    const dupKey = `${projectId}\u0000${naturalKey}`;
    if (existing.keys.has(dupKey)) { plan.exists.push(id); const hit = storedByNatural.get(dupKey); if (hit) { matchedStored.add(hit.id); contentMatched.push({ row: id, old: hit }); } continue; }
    const first = seenKeys.get(dupKey);
    if (first) { plan.duplicates.push({ row: id, of: first }); continue; }
    seenKeys.set(dupKey, id);
    pending.push({
      row: id, projectId, rigId, workDate: new Date(isoDate + "T00:00:00Z"), isoDate, holeNumber: hole, plodRef: plod, areaLocation: area, fromMeter: fromM, toMeter: toM, metres,
      workHours: hours, packMoveSet: packMove, naturalKey, sourceRef: (r.source.trim() || "sheet").slice(0, 200)
    });
  }

  // Replace match on project + date + hole (then + from_m when one hole has several intervals that day).
  const rigCodeById = new Map(existing.rigs.map((r) => [r.id, r.rigCode]));
  const rigCode = (rid: string | null) => (rid ? rigCodeById.get(rid) ?? rid : null);
  const holeKey = (projectId: string, isoDate: string, hole: string | null) => (hole ? `${projectId}\u0000${isoDate}\u0000${labelKey(hole)}` : null);
  const freeStored = new Map<string, StoredSummary[]>();
  for (const x of stored) {
    if (matchedStored.has(x.id)) continue;
    const k = holeKey(x.projectId, x.isoDate, x.holeNumber);
    if (k) freeStored.set(k, [...(freeStored.get(k) ?? []), x]);
  }
  const pendingByHole = new Map<string, DrillAdd[]>();
  for (const a of pending) { const k = holeKey(a.projectId, a.isoDate, a.holeNumber); if (k) pendingByHole.set(k, [...(pendingByHole.get(k) ?? []), a]); }
  const correct = (a: DrillAdd, old: StoredSummary) => {
    const changes = fieldDiff(mapped(old, rigCode), mapped(a, rigCode), DRILL_REPLACE_FIELDS);
    if (changes.length === 0) { plan.exists.push(a.row); contentMatched.push({ row: a.row, old }); return; } // same values under another source/key form: unchanged
    if (storedByNatural.has(`${a.projectId}\u0000${a.naturalKey}`)) { plan.errors.push({ row: a.row, message: "this correction would make the row identical to another stored summary: skip one of them" }); return; }
    plan.corrections.push({ row: a.row, table: "DrillingSummary", id: old.id, changes });
    plan.replacements.set(old.id, a);
  };
  for (const a of pending) {
    const k = holeKey(a.projectId, a.isoDate, a.holeNumber);
    const olds = k ? freeStored.get(k) ?? [] : [];
    const peers = k ? pendingByHole.get(k) ?? [] : [];
    let target: StoredSummary | null = null;
    if (olds.length === 1 && peers.length === 1) target = olds[0];
    else if (olds.length > 0) {
      const sameFrom = olds.filter((o) => o.fromMeter === a.fromMeter);
      const peersSameFrom = peers.filter((p) => p.fromMeter === a.fromMeter);
      if (sameFrom.length === 1 && peersSameFrom.length === 1) target = sameFrom[0];
      else if (sameFrom.length > 0 || peersSameFrom.length > 1) {
        plan.errors.push({ row: a.row, message: `ambiguous correction: ${olds.length} stored summar${olds.length === 1 ? "y" : "ies"} and ${peers.length} sheet row(s) for this project, date and hole; give each interval a distinct from_m, or skip rows` });
        continue;
      }
    }
    if (target) { matchedStored.add(target.id); correct(a, target); continue; }
    plan.perProject.set(a.projectId, (plan.perProject.get(a.projectId) ?? 0) + 1);
    plan.toAdd.push(a);
  }

  if (existing.billing) priceRows(plan, existing, stored, contentMatched, rigCode);

  // Not in file: stored rows of the file's projects, inside the file's date range, that no row matched (unchanged, corrected). Never deleted.
  const touched = [...pending, ...stored.filter((x) => matchedStored.has(x.id))];
  if (touched.length) {
    const projects = new Set(touched.map((x) => x.projectId));
    const dates = touched.map((x) => x.isoDate).sort();
    plan.notInFile = stored.filter((x) => projects.has(x.projectId) && !matchedStored.has(x.id) && x.isoDate >= dates[0] && x.isoDate <= dates[dates.length - 1]).length;
  }
  return plan;
}

export function drillPlanSummary(plan: DrillPlan) {
  return { toAdd: plan.toAdd.length, corrections: plan.corrections.length, ...(plan.billing ? { priced: plan.billing.priced, pricedByBasis: plan.billing.byBasis, unitMismatchLines: plan.billing.unitMismatch.length, heldForFxLines: plan.billing.heldFx.length, missingSourceLines: plan.billing.missingSource.length, notWholeMoveLines: plan.billing.notWhole.length, missingRateLines: plan.billing.missingRate.length } : {}), notInFile: plan.notInFile, alreadyImported: plan.exists.length, duplicatesInSheet: plan.duplicates.length, skipped: plan.skipped.length, held: plan.held.length, errors: plan.errors.length, projects: plan.perProject.size };
}

const MEASURE_FIELDS = new Set(["rig", "from_m", "to_m", "metres", "work_hours", "pack_move_set"]);
const unpriced = (basis: string | null | undefined) => basis == null || basis === "NONE";

/**
 * Billing feed (dec4 §2): price every row this import writes, ONCE. New rows are priced at insert. A correction is re-priced only when a measured
 * field changed or the stored row was never priced. An unchanged row that was never priced becomes a pricing correction (billable fields only), so
 * the Admin signs off the amounts like any other correction. A priced row whose measures did not change is never re-priced (rate-card edits do not
 * recalc history; the database enforces the same rule). DAY_RATE is charged once per project and day.
 */
function priceRows(plan: DrillPlan, existing: Existing, stored: StoredSummary[], contentMatched: Array<{ row: string; old: StoredSummary }>, rigCode: (id: string | null) => string | null) {
  const billing = existing.billing!;
  const out: DrillBilling = { priced: 0, byBasis: {}, unitMismatch: [], heldFx: [], missingSource: [], notWhole: [], missingRate: [], noRateLines: 0 };
  const dayOwner = new Map<string, string>();
  for (const x of stored) if (x.billableBasis === "DAY_RATE" && Number(x.billableAmount ?? "0") > 0) dayOwner.set(`${x.projectId}\u0000${x.isoDate}`, x.id);
  const price = (row: string, x: { projectId: string; isoDate: string; metres: string | null; workHours: string | null; packMoveSet: string | null }, owner: string) => {
    const contract = billing.contracts.get(x.projectId);
    if (!contract) return { amount: "0.00", basis: "NONE" as BillableBasis };
    const key = `${x.projectId}\u0000${x.isoDate}`;
    const taken = dayOwner.has(key) && dayOwner.get(key) !== owner;
    const r = summaryBillable({ isoDate: x.isoDate, metres: x.metres, workHours: x.workHours, packMoves: x.packMoveSet }, contract, billing.rates.get(x.projectId) ?? [], taken);
    if (r.basis === "DAY_RATE" && Number(r.amount) > 0) dayOwner.set(key, owner);
    for (const code of r.unitMismatch) out.unitMismatch.push({ row, itemCode: code });
    for (const code of r.held ?? []) out.heldFx.push({ row, itemCode: code });
    for (const code of r.missingSource ?? []) out.missingSource.push({ row, itemCode: code });
    for (const code of r.notWhole ?? []) out.notWhole.push({ row, itemCode: code });
    for (const code of r.missingRate ?? []) out.missingRate.push({ row, itemCode: code });
    out.noRateLines += r.unmatched.length && r.basis === "LINES" ? r.unmatched.length : 0;
    out.priced += 1;
    out.byBasis[r.basis] = (out.byBasis[r.basis] ?? 0) + 1;
    return { amount: r.amount, basis: r.basis };
  };
  const billingChanges = (old: StoredSummary, next: { amount: string; basis: BillableBasis }): FieldChange[] =>
    fieldDiff({ billable_amount: old.billableAmount ?? "0.00", billable_basis: old.billableBasis ?? null }, { billable_amount: next.amount, billable_basis: next.basis }, ["billable_amount", "billable_basis"]);

  // 1. corrections already in the plan
  const storedById = new Map(stored.map((x) => [x.id, x]));
  for (const c of plan.corrections) {
    const a = plan.replacements.get(c.id)!;
    const old = storedById.get(c.id)!;
    if (c.changes.some((x) => MEASURE_FIELDS.has(x.field)) || unpriced(old.billableBasis)) {
      const next = price(c.row, a, old.id);
      a.billableAmount = next.amount; a.billableBasis = next.basis;
      c.changes.push(...billingChanges(old, next));
    } else {
      a.billableAmount = old.billableAmount ?? "0.00"; a.billableBasis = (old.billableBasis ?? null) as BillableBasis | null;
    }
  }
  // 2. unchanged rows that were never priced: a pricing-only correction when something is billable now
  const nowPriced = new Set<string>();
  for (const { row, old } of contentMatched) {
    if (!unpriced(old.billableBasis) || plan.replacements.has(old.id)) continue;
    const next = price(row, old, old.id);
    const changes = billingChanges(old, next);
    if (next.basis === "NONE" || changes.length === 0) continue;
    plan.corrections.push({ row, table: "DrillingSummary", id: old.id, changes });
    plan.replacements.set(old.id, {
      row, projectId: old.projectId, rigId: old.rigId, workDate: new Date(old.isoDate + "T00:00:00Z"), isoDate: old.isoDate, holeNumber: old.holeNumber, plodRef: old.plodRef,
      areaLocation: old.areaLocation, fromMeter: old.fromMeter, toMeter: old.toMeter, metres: old.metres, workHours: old.workHours, packMoveSet: old.packMoveSet,
      naturalKey: old.naturalKey, sourceRef: "", billableAmount: next.amount, billableBasis: next.basis
    });
    nowPriced.add(row);
  }
  if (nowPriced.size) plan.exists = plan.exists.filter((r) => !nowPriced.has(r));
  // 3. new rows
  for (const a of plan.toAdd) { const next = price(a.row, a, `new:${a.row}`); a.billableAmount = next.amount; a.billableBasis = next.basis; }
  void rigCode;
  plan.billing = out;
}
