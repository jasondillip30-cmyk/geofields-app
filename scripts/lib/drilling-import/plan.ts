// Wave 2 item 3: validate the Admin-edited drilling sheet and decide what to insert. Pure (no database): `existing` is passed in.
// Insert-only. A row is added only when its action is `add`, every field validates, the project (and optional rig) match exactly one existing record
// of this company, and no summary with the same natural key already exists for that project (re-running a sheet adds nothing).
// naturalKey = first 32 hex of sha256 over date, hole, plod, from, to, metres, hours, pack-move and area (so the same sheet row, or the same row
// exported on two sheets, is one summary; date + hole alone would merge different intervals of one hole).
import crypto from "node:crypto";
import { hasControlChars, labelKey } from "../seed-master/text";
import type { DrillRow, DrillSheet, Existing } from "./types";

export type DrillAdd = {
  row: string; projectId: string; rigId: string | null; workDate: Date; isoDate: string; holeNumber: string | null; plodRef: string | null; areaLocation: string | null;
  fromMeter: string | null; toMeter: string | null; metres: string | null; workHours: string | null; packMoveSet: string | null; naturalKey: string; sourceRef: string;
};
export type DrillPlan = {
  errors: Array<{ row: string; message: string }>;
  toAdd: DrillAdd[];
  exists: string[];
  duplicates: Array<{ row: string; of: string }>;
  skipped: string[];
  held: string[];
  perProject: Map<string, number>;
};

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
  const plan: DrillPlan = { errors: [], toAdd: [], exists: [], duplicates: [], skipped: [], held: [], perProject: new Map() };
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
    if (existing.keys.has(dupKey)) { plan.exists.push(id); continue; }
    const first = seenKeys.get(dupKey);
    if (first) { plan.duplicates.push({ row: id, of: first }); continue; }
    seenKeys.set(dupKey, id);
    plan.perProject.set(projectId, (plan.perProject.get(projectId) ?? 0) + 1);
    plan.toAdd.push({
      row: id, projectId, rigId, workDate: new Date(isoDate + "T00:00:00Z"), isoDate, holeNumber: hole, plodRef: plod, areaLocation: area, fromMeter: fromM, toMeter: toM, metres,
      workHours: hours, packMoveSet: packMove, naturalKey, sourceRef: (r.source.trim() || "sheet").slice(0, 200)
    });
  }
  return plan;
}

export function drillPlanSummary(plan: DrillPlan) {
  return { toAdd: plan.toAdd.length, alreadyImported: plan.exists.length, duplicatesInSheet: plan.duplicates.length, skipped: plan.skipped.length, held: plan.held.length, errors: plan.errors.length, projects: plan.perProject.size };
}
