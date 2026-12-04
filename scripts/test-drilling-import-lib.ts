// Wave 2 item 3 (historical drilling summaries), pure parts: dates, the extractor, the review sheet and the plan. SYNTHETIC data only (made-up names,
// workbooks built in memory). No database. The DB behaviour is in test-mc-drilling-import-db.ts. The xlsx reader's refusals are the seed flow's
// (tested in test-seed-master-lib.ts); this test only checks that the drilling extractor goes through that same reader.
import assert from "node:assert/strict";

import { parseDrillArgs } from "./lib/drilling-import/cli";
import { extractDrillingWorkbook, parseSheetDate, suggestProject } from "./lib/drilling-import/extract";
import { buildDrillPlan, naturalKeyOf } from "./lib/drilling-import/plan";
import { buildDrillRows, DrillReviewError, parseDrillCsv, renderDrillCsv, renderDrillHtml } from "./lib/drilling-import/review-sheet";
import type { DrillRow, DrillSheet, Existing } from "./lib/drilling-import/types";
import { readXlsxBuffer, XlsxError } from "./lib/seed-master/xlsx-reader";
import { buildXlsx } from "./lib/seed-master/xlsx-fixture";
import { Prisma } from "@prisma/client";
import { deleteRestrictedResponse } from "../src/lib/db/delete-restricted";

// ---- dates ----
assert.equal(parseSheetDate("2021-03-04"), "2021-03-04");
assert.equal(parseSheetDate("44197"), "2021-01-01", "Excel serial");
assert.equal(parseSheetDate("44197.5"), "2021-01-01");
assert.equal(parseSheetDate("4 Mar 2021"), "2021-03-04");
assert.equal(parseSheetDate("04-March-2021"), "2021-03-04");
// day-first slash dates (Jason, Dec 4): 01/02/2021 is 1 February, not 2 January. A d/m/y that does not exist is refused.
assert.equal(parseSheetDate("01/02/2021"), "2021-02-01", "day-first: 1 Feb, not 2 Jan");
assert.equal(parseSheetDate("13/02/2021"), "2021-02-13");
assert.equal(parseSheetDate("1/2/21"), "2021-02-01");
assert.equal(parseSheetDate("29/02/2020"), "2020-02-29");
assert.equal(parseSheetDate("29/02/2021"), null, "29 Feb 2021 does not exist");
assert.equal(parseSheetDate("31/04/2021"), null, "31 April does not exist");
assert.equal(parseSheetDate("02/13/2021"), null, "month 13 is not a real d/m/y date");
assert.equal(parseSheetDate("00/01/2021"), null);
assert.equal(parseSheetDate("32/01/2021"), null);
for (const bad of ["2021-02-30", "", "Total", "12", "99999", "2021-13-01"]) assert.equal(parseSheetDate(bad), null, bad)

// ---- a synthetic DD_Charges-style workbook ----
const header = ["Quote Items", "Hole No", "Plod No", "From", "To", "0-50m", "50-100m", "100+ m", "HRS", "Pack Move Set", "Rate", "Crew Pay"];
const wb = buildXlsx([
  {
    name: "DD_Charges",
    rows: [
      ["Client:", "Acme Test Co"], ["Job No", "Testfield Pit"], ["Area", "North Block"], [], header,
      [44197, "DH-01", "P-1", 0, 40, 40, undefined, undefined, 10, 1, 987654, 555111],
      ["2021-01-02", "DH-01", "P-2", 40, 90, 10, 40, undefined, 11, undefined, 987654, 555111],
      ["2021-01-03", "DH-02", undefined, undefined, undefined, undefined, undefined, undefined, 8, undefined],
      ["2021-01-04", undefined, undefined, undefined, undefined, undefined, undefined, undefined, 6],
      ["01/02/2021", "DH-03", undefined, 0, 12],
      ["31/02/2021", "DH-05", undefined, 0, 8],
      ["Total", undefined, undefined, undefined, undefined, 50],
      ["2021-01-05", "DH-04", undefined, "n/a", 30, undefined, undefined, undefined, "x"],
      ["2021-01-06", undefined, undefined, undefined, undefined]
    ]
  },
  { name: "Summary", rows: [["Row Labels", "Sum"], ["a", 1]] },
  { name: "Notes", rows: [["just text"]] }
]);
const data = readXlsxBuffer(wb);
const ex = extractDrillingWorkbook("abcd1234", data);
assert.equal(ex.sheetsRead, 1);
assert.equal(ex.sheetsSkipped, 2);
const byHole = (h: string) => ex.candidates.filter((c) => c.hole === h);
assert.equal(ex.candidates.length, 7, "7 data rows: the Total row and the empty-data row are not rows");
const first = ex.candidates[0];
assert.deepEqual([first.date, first.hole, first.plod, first.fromM, first.toM, first.metres, first.hours, first.packMove, first.area], ["2021-01-01", "DH-01", "P-1", "0.00", "40.00", "40.00", "10.00", "1.00", "North Block"]);
assert.equal(ex.candidates[1].metres, "50.00", "band sum (10 + 40), agrees with To minus From");
assert.equal(byHole("DH-02")[0].sparse, false, "a hole with hours is kept");
assert.equal(ex.candidates[3].sparse, true, "no hole and no metres is sparse (skipped by default)");
assert.equal(ex.candidates[4].date, "2021-02-01", "01/02/2021 is 1 Feb (day-first), not left blank");
assert.ok(!/ambiguous/.test(ex.candidates[4].notes));
assert.equal(ex.candidates[5].date, "", "31/02/2021 is not a real d/m/y date");
assert.match(ex.candidates[5].notes, /not a real day\/month\/year|YYYY-MM-DD/);
assert.match(byHole("DH-04")[0].notes, /From is not a number/);
assert.match(byHole("DH-04")[0].notes, /HRS is not a number/);
assert.equal(byHole("DH-04")[0].metres, "", "no from: metres stays empty, never guessed");
assert.ok(!JSON.stringify(ex.candidates).includes("987654") && !JSON.stringify(ex.candidates).includes("555111"), "rate and pay columns are never read");

// ---- project suggestion ----
const existing: Existing = {
  projects: [
    { id: "p1", name: "Testfield Pit", clientId: "c1", clientName: "Acme Test Co" },
    { id: "p2", name: "Other Pit", clientId: "c2", clientName: "Beta Test Co" },
    { id: "p3", name: "Twin Pit", clientId: "c1", clientName: "Acme Test Co" },
    { id: "p4", name: "twin pit", clientId: "c2", clientName: "Beta Test Co" }
  ],
  rigs: [{ id: "r1", rigCode: "RIG-1" }, { id: "r2", rigCode: "RIG-2" }, { id: "r3", rigCode: "rig-2" }],
  keys: new Set(),
  stored: []
};
assert.deepEqual(suggestProject(ex.titles.get("abcd1234:DD_Charges")!, existing), { project: "Testfield Pit", client: "Acme Test Co" });
assert.equal(suggestProject([{ kind: "job", value: "Twin Pit" }], existing), null, "ambiguous without a client: no guess");
assert.deepEqual(suggestProject([{ kind: "job", value: "Twin Pit" }, { kind: "client", value: "Beta Test Co" }], existing), { project: "twin pit", client: "Beta Test Co" });
assert.equal(suggestProject([{ kind: "job", value: "Nope" }], existing), null);

// ---- review sheet ----
const rows = buildDrillRows(ex.candidates, ex.titles, existing);
assert.deepEqual(rows.map((r) => r.action), ["add", "add", "add", "skip", "add", "review", "add"], "complete: add; sparse: skip; invalid date: review");
assert.equal(rows[0].project, "Testfield Pit");
const noProject = buildDrillRows(ex.candidates, new Map(), existing);
assert.ok(noProject.every((r) => r.action !== "add"), "no project known: nothing starts as add");
const evil = rows.map((r, i) => (i === 0 ? { ...r, hole: "=HYPERLINK(\"x\")", area: "@evil, \"q\"" } : r));
const csv = renderDrillCsv("geofields", evil);
const back = parseDrillCsv(csv);
assert.equal(back.company, "geofields");
assert.deepEqual(back.rows, evil, "round trips, including formula-looking and quoted text");
assert.ok(csv.includes("'=HYPERLINK"), "neutralised in the file");
assert.ok(!renderDrillHtml("geofields", evil, "now").includes("<script"), "html is escaped");
assert.ok(renderDrillHtml("geofields", [{ ...rows[0], notes: "<script>x</script>" }], "now").includes("&lt;script&gt;"));
for (const bad of ["", "#review-sheet,v1,geofields\n", "#drilling-review-sheet,v1,geofields\nrow,x\n"]) assert.throws(() => parseDrillCsv(bad), DrillReviewError);

// ---- plan ----
const R = (o: Partial<DrillRow>): DrillRow => ({ row: "d0001", source: "f:s#r6", date: "2021-01-01", project: "Testfield Pit", client: "", rig: "", hole: "DH-1", plod: "", fromM: "0", toM: "10", metres: "10", hours: "5", packMove: "", area: "", action: "add", status: "ready", notes: "", ...o });
const S = (rs: DrillRow[]): DrillSheet => ({ company: "geofields", rows: rs });
const now = new Date("2026-12-04T12:00:00Z");
const ok = buildDrillPlan(S([R({}), R({ row: "d0002", rig: "RIG-1", hole: "DH-2" }), R({ row: "d0003", action: "skip" }), R({ row: "d0004", action: "hold" })]), existing, now);
assert.deepEqual(ok.errors, []);
assert.equal(ok.toAdd.length, 2);
assert.deepEqual([ok.skipped, ok.held], [["d0003"], ["d0004"]]);
assert.equal(ok.toAdd[0].projectId, "p1");
assert.equal(ok.toAdd[1].rigId, "r1");
assert.equal(ok.toAdd[0].fromMeter, "0.00");
assert.ok(!("billableAmount" in ok.toAdd[0]), "the plan carries no billing amount");
const msgs = (r: DrillRow) => buildDrillPlan(S([r]), existing, now).errors.map((e) => e.message).join("|");
assert.match(msgs(R({ date: "2021-02-30" })), /real date/);
assert.match(msgs(R({ date: "2027-01-01" })), /between/);
assert.match(msgs(R({ date: "1980-01-01" })), /between/);
assert.match(msgs(R({ fromM: "-1" })), /from_m must be/);
assert.match(msgs(R({ metres: "abc" })), /metres must be/);
assert.match(msgs(R({ metres: "10.123" })), /metres must be/);
assert.match(msgs(R({ metres: "99999" })), /over/);
assert.match(msgs(R({ fromM: "20", toM: "10" })), /less than/);
assert.match(msgs(R({ project: "Nope" })), /project not found/);
assert.match(msgs(R({ project: "" })), /project is required/);
assert.match(msgs(R({ project: "Twin Pit" })), /more than one project/);
assert.equal(msgs(R({ project: "Twin Pit", client: "Beta Test Co" })), "");
assert.match(msgs(R({ client: "Beta Test Co" })), /does not match/);
assert.match(msgs(R({ rig: "RIG-9" })), /rig code not found/);
assert.match(msgs(R({ rig: "RIG-2" })), /more than one rig/);
assert.match(msgs(R({ hole: "", plod: "", fromM: "", toM: "", metres: "", hours: "", packMove: "" })), /nothing to record/);
assert.match(msgs(R({ action: "review" })), /still `review`/);
assert.match(msgs(R({ action: "maybe" })), /must be add/);
assert.match(msgs(R({ row: "x1" })), /row id/);
assert.match(msgs(R({ hole: "a\u0007b" })), /control/);
assert.equal(buildDrillPlan(S([R({}), R({})]), existing, now).errors.length, 1, "duplicate row id");
// duplicates and already-imported rows
const dup = buildDrillPlan(S([R({}), R({ row: "d0002" })]), existing, now);
assert.deepEqual([dup.toAdd.length, dup.duplicates], [1, [{ row: "d0002", of: "d0001" }]]);
const key = naturalKeyOf(["2021-01-01", "DH-1", null, "0.00", "10.00", "10.00", "5.00", null, null]);
assert.equal(key, ok.toAdd[0].naturalKey, "key is over the normalised values");
const again = buildDrillPlan(S([R({})]), { ...existing, keys: new Set([`p1\u0000${key}`]) }, now);
assert.deepEqual([again.toAdd.length, again.exists], [0, ["d0001"]]);
assert.equal(buildDrillPlan(S([R({ toM: "11", metres: "11" })]), { ...existing, keys: new Set([`p1\u0000${key}`]) }, now).toAdd.length, 1, "a different interval of the same hole and date is a different summary");
assert.equal(buildDrillPlan(S([R({}), R({ row: "d0002", project: "Twin Pit", client: "Acme Test Co" })]), existing, now).toAdd.length, 2, "same row on a different project is kept");

// ---- delete of a project or rig that still has summaries: P2003 -> 409 ----
{
  const p2003 = (constraint: string) => new Prisma.PrismaClientKnownRequestError("Foreign key constraint violated", { code: "P2003", clientVersion: "0", meta: { constraint } });
  const hit = deleteRestrictedResponse("project", p2003("DrillingSummary_projectId_fkey"));
  assert.equal(hit?.status, 409);
  const generic = deleteRestrictedResponse("rig", p2003("RigUsage_rigId_fkey"));
  assert.equal(generic?.status, 409);
  assert.equal(deleteRestrictedResponse("project", new Error("nope")), null);
}

// ---- command line ----
assert.deepEqual(parseDrillArgs(["extract", "--company=GeoFields", "--input=/x/a.xlsx", "--out=/x/o"]), { command: "extract", company: parseDrillArgs(["extract", "--company=geofields", "--input=/x/a.xlsx", "--out=/x/o"]).company, inputs: ["/x/a.xlsx"], out: "/x/o" });
const imp = parseDrillArgs(["import", "--company=geofields", "--sheet=/x/s.csv"]);
assert.deepEqual([imp.command, (imp as { execute: boolean }).execute], ["import", false], "dry run by default");
for (const bad of [["import", "--company=geofields", "--sheet=/x/s.csv", "--execute"], ["import", "--company=geofields", "--sheet=/x/s.csv", "--actor=a@b.c"], ["import", "--company=geofields", "--sheet=/x/s.csv", "--execute", "--actor=a@b.c", "--sign-off=XYZ"], ["extract", "--company=geofields", "--out=/x"], ["nope"], ["import", "--sheet=/x"]]) {
  assert.throws(() => parseDrillArgs(bad), /./, bad.join(" "));
}
// the extractor goes through the hardened reader: a non-xlsx buffer is refused
assert.throws(() => readXlsxBuffer(Buffer.from("not a zip")), XlsxError);
console.log("drilling import lib tests passed");
