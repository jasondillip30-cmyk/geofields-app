// Wave 2, dec4 spec §3 (Q3 reversed), pure parts of the audited replace: per-field diff, the sign-off code that signs the diff, the diff file,
// and the match-then-replace plans for clients, projects and drilling summaries. SYNTHETIC data only. No database (see the two -db tests).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { assertSignOff, correctionLine, DiffFileConflictError, writeDiffFileOnce, fieldDiff, renderDiffCsv, replaceSignOff, SignOffMismatchError, type Correction } from "./lib/replace/audited-replace";
import { buildDrillPlan, naturalKeyOf } from "./lib/drilling-import/plan";
import type { DrillRow, Existing as DrillExisting, StoredSummary } from "./lib/drilling-import/types";
import { buildPlan, planSummary } from "./lib/seed-master/plan";
import type { Existing, SheetRow } from "./lib/seed-master/types";

const NOW = new Date("2026-12-04T12:00:00Z");

// ---- fieldDiff: mapped fields only, old -> new ----
assert.deepEqual(fieldDiff({ a: "1", b: "x", c: null }, { a: "1", b: "y", c: "z", d: "ignored" }, ["a", "b", "c"]), [{ field: "b", old: "x", new: "y" }, { field: "c", old: null, new: "z" }]);
assert.deepEqual(fieldDiff({ a: "1" }, { a: "1" }, ["a"]), []);

// ---- sign-off: the sheet code with no corrections; with corrections it signs every old and new value ----
const sha = "ab".repeat(32);
const corr: Correction[] = [{ row: "d0001", table: "DrillingSummary", id: "s1", changes: [{ field: "metres", old: "10.00", new: "12.00" }] }];
assert.equal(replaceSignOff(sha, []), sha.slice(0, 12), "insert-only: unchanged sheet code");
const code = replaceSignOff(sha, corr);
assert.match(code, /^[0-9a-f]{12}$/);
assert.notEqual(code, sha.slice(0, 12));
assert.notEqual(replaceSignOff(sha, [{ ...corr[0], changes: [{ field: "metres", old: "11.00", new: "12.00" }] }]), code, "a different stored (old) value changes the code");
assert.notEqual(replaceSignOff(sha, [{ ...corr[0], changes: [{ field: "metres", old: "10.00", new: "13.00" }] }]), code, "a different new value changes the code");
assert.notEqual(replaceSignOff("cd".repeat(32), corr), code, "a different sheet changes the code");
const two: Correction[] = [corr[0], { row: "d0002", table: "DrillingSummary", id: "s0", changes: [{ field: "area", old: null, new: "N" }] }];
assert.equal(replaceSignOff(sha, two), replaceSignOff(sha, [...two].reverse()), "order of corrections does not matter");
assert.equal(assertSignOff("Import", sha, corr, code), code);
assert.throws(() => assertSignOff("Import", sha, corr, null), SignOffMismatchError, "corrections always need a code");
assert.throws(() => assertSignOff("Import", sha, corr, sha.slice(0, 12)), /sign-off does not match/, "the bare sheet code does not sign a diff");
assert.equal(assertSignOff("Seed", sha, [], null), sha.slice(0, 12), "insert-only library call without a code keeps working");

// ---- stdout line has field names only; the diff file has values, formula-neutralised ----
assert.equal(correctionLine(corr[0]), "REPLACE d0001 (DrillingSummary): metres");
const csv = renderDiffCsv([{ row: "p01", table: "Project", id: "p1", changes: [{ field: "location", old: "Old Camp", new: "=HYPERLINK(1)" }] }], 3, 2);
assert.match(csv, /^row,table,id,field,old,new\r\n/);
assert.match(csv, /p01,Project,p1,location,Old Camp,'=HYPERLINK\(1\)/);
assert.match(csv, /1 correction\(s\); 3 unchanged; 2 stored row\(s\) not in the file/);

// ---- diff file: exclusive create; an existing file is reused only if it is a regular 0600 file with exactly this content ----
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "replace-diff-"));
  try {
    const f = path.join(dir, "s.csv.replace-diff-abc.csv");
    assert.equal(writeDiffFileOnce(f, "a,b\r\n"), "written");
    assert.equal(fs.statSync(f).mode & 0o777, 0o600);
    assert.equal(writeDiffFileOnce(f, "a,b\r\n"), "same");
    assert.throws(() => writeDiffFileOnce(f, "a,c\r\n"), DiffFileConflictError);
    assert.equal(fs.readFileSync(f, "utf8"), "a,b\r\n", "never overwritten");
    fs.chmodSync(f, 0o644);
    assert.throws(() => writeDiffFileOnce(f, "a,b\r\n"), /not private/);
    const target = path.join(dir, "elsewhere.txt");
    fs.writeFileSync(target, "a,b\r\n", { mode: 0o600 });
    const link = path.join(dir, "link.csv");
    fs.symlinkSync(target, link);
    assert.throws(() => writeDiffFileOnce(link, "x"), /not a regular file/);
    assert.equal(fs.readFileSync(target, "utf8"), "a,b\r\n", "a symlink is never followed for writing");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---- seed plan: match then replace (clients and projects) ----
const S = (o: Partial<SheetRow>): SheetRow => ({ row: "c01", type: "client", suggestedName: "", finalName: "", action: "add", client: "", location: "", startDate: "", endDate: "", status: "ok", sources: "", notes: "", ...o });
const existing: Existing = {
  clients: [{ id: "c1", name: "Acme Test Co" }, { id: "c2", name: "Gone Test Co" }],
  projects: [
    { id: "p1", name: "North Pit", clientId: "c1", location: "Camp A", startDate: new Date("2024-01-01"), endDate: null },
    { id: "p2", name: "South Pit", clientId: "c1", location: "Camp B", startDate: new Date("2024-02-01"), endDate: new Date("2024-12-31") },
    { id: "p3", name: "Old Pit", clientId: "c2", location: "Camp C", startDate: new Date("2020-01-01"), endDate: null }
  ]
};
const plan = buildPlan({ company: "geo", rows: [
  S({ row: "c01", suggestedName: "acme test co" }), // suggested spelling only: unchanged
  S({ row: "c02", suggestedName: "acme test co", finalName: "ACME Test Co", action: "skip" }),
  S({ row: "p01", type: "project", suggestedName: "north pit", client: "c01", location: "Camp A2", startDate: "2024-01-01", endDate: "2025-06-30" }),
  S({ row: "p02", type: "project", suggestedName: "South Pit", client: "Acme Test Co" }), // blanks keep the stored values: unchanged
  S({ row: "p03", type: "project", suggestedName: "South Pit", finalName: "South Pit Two", client: "Acme Test Co", action: "skip" }),
  S({ row: "p04", type: "project", suggestedName: "New Pit", client: "c01", location: "Camp N", startDate: "2025-01-01" })
] }, existing, NOW);
assert.deepEqual(plan.errors, []);
assert.deepEqual(plan.corrections, [{ row: "p01", table: "Project", id: "p1", changes: [{ field: "location", old: "Camp A", new: "Camp A2" }, { field: "end_date", old: null, new: "2025-06-30" }] }]);
assert.deepEqual(plan.exists.map((e) => e.row), ["c01", "p02"]);
assert.deepEqual(plan.projectsToAdd.map((p) => p.row), ["p04"], "new rows still insert");
assert.deepEqual(plan.notInFile, { clients: 1, projects: 1 }, "Gone Test Co and Old Pit are listed, never deleted");
assert.equal(planSummary(plan).corrections, 1);
const named = buildPlan({ company: "geo", rows: [S({ row: "c01", suggestedName: "acme test co", finalName: "ACME Test Co" })] }, existing, NOW);
assert.deepEqual(named.corrections, [{ row: "c01", table: "Client", id: "c1", changes: [{ field: "name", old: "Acme Test Co", new: "ACME Test Co" }] }], "an explicit final_name is a correction");
const bad = buildPlan({ company: "geo", rows: [S({ row: "c01", suggestedName: "Acme Test Co" }), S({ row: "p01", type: "project", suggestedName: "South Pit", client: "c01", startDate: "2025-02-01" })] }, existing, NOW);
assert.match(bad.errors.map((e) => e.message).join("|"), /end_date is before start_date/, "a correction is validated against the stored value it keeps");

// ---- drilling plan: company + project + date + hole ----
const R = (o: Partial<DrillRow>): DrillRow => ({ row: "d0001", source: "f:s#r6", date: "2021-01-01", project: "Pit One", client: "", rig: "", hole: "DH-1", plod: "", fromM: "0", toM: "10", metres: "10", hours: "5", packMove: "", area: "", action: "add", status: "ready", notes: "", ...o });
const st = (o: Partial<StoredSummary>): StoredSummary => {
  const x = { id: "s1", projectId: "p1", isoDate: "2021-01-01", holeNumber: "DH-1", plodRef: null, areaLocation: null, rigId: null, fromMeter: "0.00", toMeter: "10.00", metres: "10.00", workHours: "5.00", packMoveSet: null, naturalKey: "", ...o };
  x.naturalKey = naturalKeyOf([x.isoDate, x.holeNumber, x.plodRef, x.fromMeter, x.toMeter, x.metres, x.workHours, x.packMoveSet, x.areaLocation]);
  return x;
};
const dEx = (stored: StoredSummary[]): DrillExisting => ({
  projects: [{ id: "p1", name: "Pit One", clientId: "c1", clientName: "Acme Test Co" }], rigs: [{ id: "r1", rigCode: "RIG-1" }],
  keys: new Set(stored.map((x) => `${x.projectId}\u0000${x.naturalKey}`)), stored
});
const dsheet = (rows: DrillRow[]) => ({ company: "geo", rows });

let dp = buildDrillPlan(dsheet([R({})]), dEx([st({})]), NOW);
assert.deepEqual([dp.exists, dp.toAdd.length, dp.corrections.length, dp.notInFile], [["d0001"], 0, 0, 0], "same values: unchanged");
dp = buildDrillPlan(dsheet([R({ toM: "12", metres: "12", rig: "rig-1", area: "North" })]), dEx([st({})]), NOW);
assert.deepEqual(dp.corrections, [{ row: "d0001", table: "DrillingSummary", id: "s1", changes: [
  { field: "rig", old: null, new: "RIG-1" }, { field: "area", old: null, new: "North" }, { field: "to_m", old: "10.00", new: "12.00" }, { field: "metres", old: "10.00", new: "12.00" }
] }], "same project + date + hole, different values: a correction of that row");
assert.equal(dp.toAdd.length, 0);
assert.equal(dp.replacements.get("s1")!.metres, "12.00");
dp = buildDrillPlan(dsheet([R({ hole: "DH-2" })]), dEx([st({})]), NOW);
assert.deepEqual([dp.toAdd.length, dp.corrections.length, dp.notInFile], [1, 0, 1], "another hole: new row; the stored one is not in the file");
dp = buildDrillPlan(dsheet([R({ hole: "" })]), dEx([st({ holeNumber: null })]), NOW);
assert.deepEqual([dp.toAdd.length, dp.corrections.length], [0, 0]);
dp = buildDrillPlan(dsheet([R({ hole: "", metres: "9" })]), dEx([st({ holeNumber: null })]), NOW);
assert.deepEqual([dp.toAdd.length, dp.corrections.length], [1, 0], "no hole: never a correction, only unchanged or new");
// two intervals of one hole on one day: paired on from_m
const twoStored = [st({ id: "s1" }), st({ id: "s2", fromMeter: "10.00", toMeter: "20.00" })];
dp = buildDrillPlan(dsheet([R({ row: "d0001", metres: "9" }), R({ row: "d0002", fromM: "10", toM: "20", metres: "10" })]), dEx(twoStored), NOW);
assert.deepEqual([dp.corrections.map((c) => [c.row, c.id]), dp.exists], [[["d0001", "s1"]], ["d0002"]], "the changed interval is matched on from_m");
dp = buildDrillPlan(dsheet([R({ row: "d0001", metres: "9" }), R({ row: "d0002", metres: "8" })]), dEx(twoStored), NOW);
assert.match(dp.errors.map((e) => e.message).join("|"), /ambiguous correction/, "two sheet rows for one stored interval: settle it on the sheet");
dp = buildDrillPlan(dsheet([R({ row: "d0001", fromM: "5", toM: "10", metres: "5" })]), dEx(twoStored), NOW);
assert.deepEqual([dp.toAdd.length, dp.corrections.length, dp.notInFile], [1, 0, 2], "a new interval with its own from_m is a new row");
// a correction that would duplicate another stored row is refused
const dupStored = [st({ id: "s1" }), st({ id: "s2", holeNumber: "DH-9", metres: "12.00", toMeter: "12.00" })];
dp = buildDrillPlan(dsheet([R({ toM: "12", metres: "12" }), R({ row: "d0002", hole: "DH-9", toM: "12", metres: "12" })]), dEx(dupStored), NOW);
assert.equal(dp.corrections.length, 1, "control: different holes, so different natural keys");

console.log("audited-replace lib passed: field diff, diff sign-off, CSV diff file, client/project and drilling match-then-replace, ambiguity, not-in-file");
