// Wave 2 item 1 (master-data seed), pure parts: labels and CSV, the hardened xlsx reader, the extractor, the review sheet and the plan.
// SYNTHETIC data only (made-up names, built in memory). No database. The DB behaviour is in test-mc-seed-master-db.ts.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { extractWorkbook, groupCandidates, MAX_CANDIDATES } from "./lib/seed-master/extract";
import { buildPlan } from "./lib/seed-master/plan";
import { buildReviewRows, parseReviewCsv, renderReviewCsv, renderReviewHtml, ReviewSheetError } from "./lib/seed-master/review-sheet";
import { assertOffRepo, assertSeedTarget, parseSeedArgs, writeNewPrivateFile } from "./lib/seed-master/cli";
import { csvParse, csvStringify, labelKey, looseKey, neutralizeCell, normalizeLabel, parseIsoDate, restoreCell, validateName } from "./lib/seed-master/text";
import { readXlsxBuffer, readXlsxFile, XLSX_LIMITS, XlsxError } from "./lib/seed-master/xlsx-reader";
import { buildXlsx, colName, zip, zipEntries } from "./lib/seed-master/xlsx-fixture";
import type { Existing, ParsedSheet, SheetRow } from "./lib/seed-master/types";

const throwsXlsx = (buf: Buffer, re: RegExp) => assert.throws(() => readXlsxBuffer(buf), (e) => e instanceof XlsxError && re.test(e.message));

// ---- labels, CSV, dates ----
assert.equal(normalizeLabel("  Acme\u00a0  Mining\tLtd "), "Acme Mining Ltd");
assert.equal(labelKey(" ACME  mining Ltd"), labelKey("Acme Mining ltd"));
assert.notEqual(labelKey("Acme Mining"), labelKey("Acme-Mining"), "different names are never merged by the strict key");
assert.equal(looseKey("Acme-Mining Ltd."), looseKey("acme mining ltd"), "the loose key is only a suggestion helper");
assert.equal(validateName("", 10), "is empty");
assert.match(validateName("a\nb", 10) ?? "", /control/);
assert.match(validateName("x".repeat(11), 10) ?? "", /longer than 10/);
assert.equal(validateName("x".repeat(10), 10), null);
for (const v of ["=1+1", "+x", "-x", "@SUM(A1)", "\tx"]) {
  assert.equal(neutralizeCell(v), `'${v}`);
  assert.equal(restoreCell(neutralizeCell(v)), v, "round trip");
}
assert.equal(neutralizeCell("plain"), "plain");
assert.equal(restoreCell("'plain"), "'plain", "an apostrophe before an ordinary character is the Admin's own");
const tricky = [["a,b", 'say "hi"', "line1\nline2", ""], ["=cmd", "x", "y", "z"]];
assert.deepEqual(csvParse(csvStringify(tricky)), tricky);
assert.deepEqual(csvParse("\ufeffa,b\r\nc,d"), [["a", "b"], ["c", "d"]]);
assert.throws(() => csvParse('a,"b'), /unterminated/);
assert.ok(parseIsoDate("2026-02-28") && !parseIsoDate("2026-02-30") && !parseIsoDate("26-2-3") && !parseIsoDate("2026-13-01"));

// ---- xlsx reader: good files ----
const goodSheets = [
  { name: "Alpha", rows: [["Company:", "Acme Test Co"], ["Period Ending", "2026-01-31"], [], ["PROJECT", "Cost"], ["North Pit", 5], ["South Pit", { f: "SUM(B1:B2)", v: "7" }]] },
  { name: "Notes", rows: [["a & b < c", undefined, "d"]] }
];
for (const sharedStrings of [true, false]) {
  const wb = readXlsxBuffer(buildXlsx(goodSheets, { sharedStrings }));
  assert.equal(wb.sheets.length, 2);
  assert.equal(wb.sheets[0].rows[0][1], "Acme Test Co");
  assert.equal(wb.sheets[0].rows[5][1], "7", "a formula cell reads its cached value, it is never evaluated");
  assert.equal(wb.formulaCells, 1);
  assert.equal(wb.sheets[1].rows[0][0], "a & b < c");
  assert.equal(wb.sheets[1].rows[0][2], "d");
}
assert.equal(colName(0), "A"); assert.equal(colName(26), "AA");

// ---- xlsx reader: refusals (each names the problem, never a cell's value) ----
throwsXlsx(Buffer.from("not a zip at all"), /not a zip/);
throwsXlsx(buildXlsx(goodSheets, { extraParts: { "xl/vbaProject.bin": "x" } }), /macros/);
throwsXlsx(buildXlsx(goodSheets, { extraParts: { "xl/externalLinks/externalLink1.xml": "x" } }), /external links/);
throwsXlsx(buildXlsx(goodSheets, { extraParts: { "xl/embeddings/oleObject1.bin": "x" } }), /embedded objects/);
throwsXlsx(buildXlsx(goodSheets, { mainContentType: "application/vnd.ms-excel.sheet.macroEnabled.main+xml" }), /macro-enabled/);
throwsXlsx(buildXlsx(goodSheets, { extraXmlPrefix: '<!DOCTYPE x [<!ENTITY a "b">]>' }), /DOCTYPE or ENTITY/);
throwsXlsx(buildXlsx(goodSheets, { extraParts: { "xl/worksheets/_rels/sheet1.xml.rels": '<Relationships><Relationship Id="x" Type="http://x/oleObject" Target="file:///etc/passwd" TargetMode="External"/></Relationships>' } }), /external relationship/);
assert.doesNotThrow(() => readXlsxBuffer(buildXlsx(goodSheets, { extraParts: { "xl/worksheets/_rels/sheet1.xml.rels": '<Relationships><Relationship Id="h" Type="http://x/relationships/hyperlink" Target="https://example.invalid/" TargetMode="External"/></Relationships>' } })), "a hyperlink is tolerated (never followed)");
throwsXlsx(buildXlsx([{ name: "S", rows: [["x", { f: "A1+1" }]] }]), /S!B1: formula has no cached value/);
throwsXlsx(buildXlsx([{ name: "S", rows: [["x", { err: "#REF!" }]] }]), /S!B1: cell holds an error value/);
throwsXlsx(buildXlsx([{ name: "S", rows: [["x", { f: "[1]Sheet1!A1", v: "5" }]] }]), /S!B1: formula refers to an external workbook/);
throwsXlsx(buildXlsx([{ name: "S", rows: [["x".repeat(XLSX_LIMITS.cellChars + 1)]] }], { sharedStrings: false }), /S!A1: cell is longer/);
throwsXlsx(buildXlsx([{ name: "S", rows: [["x".repeat(XLSX_LIMITS.cellChars + 1)]] }]), /shared string is longer/);
throwsXlsx(buildXlsx([{ name: "S", rows: [Array.from({ length: XLSX_LIMITS.cols + 1 }, (_, i) => `c${i}`)] }]), /S!AY1: more than 50 columns/);
throwsXlsx(buildXlsx(Array.from({ length: XLSX_LIMITS.sheets + 1 }, (_, i) => ({ name: `S${i}`, rows: [["a"]] }))), /more than 20 sheets/);
{
  const rows = Array.from({ length: XLSX_LIMITS.rows + 1 }, () => ["a"]);
  throwsXlsx(buildXlsx([{ name: "S", rows }]), /more than 20000 rows/);
}
throwsXlsx(buildXlsx(goodSheets, { declaredSizeFor: { name: "xl/workbook.xml", size: XLSX_LIMITS.uncompressedBytes + 1 } }), /uncompressed size/);
throwsXlsx(buildXlsx(goodSheets, { declaredSizeFor: { name: "xl/workbook.xml", size: 5 } }), /does not inflate to its declared size|size mismatch/);
throwsXlsx(Buffer.concat([buildXlsx(goodSheets), Buffer.alloc(XLSX_LIMITS.fileBytes)]), /larger than 10 MB/);
{
  // A zip whose central directory names an unsafe path is refused.
  const bad = zip([{ name: "../evil.xml", data: Buffer.from("x") }]);
  throwsXlsx(bad, /unsafe entry name/);
  const noTypes = zip([{ name: "xl/workbook.xml", data: Buffer.from("<workbook/>") }]);
  throwsXlsx(noTypes, /Content_Types/);
}
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "seed-lib-"));
  try {
    for (const ext of ["xlsm", "xls", "xlsb", "csv"]) {
      const p = path.join(dir, `a.${ext}`);
      fs.writeFileSync(p, buildXlsx(goodSheets));
      assert.throws(() => readXlsxFile(p), /only \.xlsx/);
    }
    const p = path.join(dir, "ok.xlsx");
    fs.writeFileSync(p, buildXlsx(goodSheets));
    assert.equal(readXlsxFile(p).sheets.length, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// ---- extractor ----
const wbA = readXlsxBuffer(buildXlsx([
  { name: "Q1 Job", rows: [["Company:", "Acme Test Co"], ["Area:", "North Basin"], ["Period Ending", "2026-01-31"], [], ["PROJECT", "Cost"], ["Pit One", 1], ["PIT ONE", 2], ["Pit Two", 3], ["Total", 9]] },
  { name: "Pivot", rows: [["Row Labels", "Sum"], ["Acme Test Co", 1]] },
  { name: "Blank", rows: [] },
  { name: "General Summary", rows: [["Client", "Other Test Co"], ["x"]] }
]));
const ex = extractWorkbook("deadbeef", wbA);
assert.equal(ex.sheetsRead, 2);
assert.deepEqual(ex.sheetsSkipped.map((s) => s.reason).sort(), ["empty sheet", "pivot (Row Labels)"]);
const cands = groupCandidates(ex.raws);
const names = (t: string) => cands.filter((c) => c.type === t).map((c) => c.name);
assert.deepEqual(names("client").sort(), ["Acme Test Co", "Other Test Co"]);
const pitOne = cands.find((c) => c.key === "pit one")!;
assert.equal(pitOne.weak, false);
assert.deepEqual(pitOne.variants, ["PIT ONE"]);
assert.equal(pitOne.clientKey, "acme test co");
assert.ok(!names("project").includes("Total"), "a total row is not a project");
assert.ok(!cands.some((c) => /2026/.test(c.name)), "a period-ending date is never a name");
const area = cands.find((c) => c.key === "north basin")!;
assert.equal(area.weak, true, "Area is a weak project guess");
assert.equal(cands.find((c) => c.key === "q1 job")!.weak, true, "a sheet name is a weak guess");
assert.ok(!cands.some((c) => c.type === "client" && c.key === "pivot"));
assert.ok(!cands.some((c) => c.type === ("rig" as never)), "rigs are never extracted");
assert.ok(ex.raws.every((r) => /^deadbeef:/.test(r.source)), "sources carry a file id, not a file name");
assert.throws(() => groupCandidates(Array.from({ length: MAX_CANDIDATES + 1 }, (_, i) => ({ type: "project" as const, name: `P${i}`, source: "s", kind: "column:PROJECT", weak: false }))), /Extract refused/);

// ---- review sheet ----
const existing: Existing = { clients: [{ id: "cl_1", name: "acme test co" }], projects: [{ id: "pr_1", name: "Pit Two", clientId: "cl_1" }] };
const rows = buildReviewRows(cands, existing);
assert.ok(rows.every((r) => r.type !== "rig"));
const acme = rows.find((r) => r.type === "client" && r.suggestedName === "Acme Test Co")!;
assert.deepEqual([acme.status, acme.action], ["exists", "skip"], "an existing client is pre-marked skip");
assert.equal(rows.find((r) => r.suggestedName === "Other Test Co")!.action, "review", "nothing is pre-approved");
assert.equal(rows.find((r) => r.suggestedName === "Pit Two")!.status, "exists");
const csv = renderReviewCsv("test-co", rows);
const parsedBack = parseReviewCsv(csv);
assert.equal(parsedBack.company, "test-co");
assert.deepEqual(parsedBack.rows.map((r) => r.row), rows.map((r) => r.row));
assert.deepEqual(parsedBack.rows.map((r) => r.suggestedName), rows.map((r) => r.suggestedName));
{
  const inj = renderReviewCsv("test-co", [{ ...rows[0], suggestedName: "=HYPERLINK(\"x\")", notes: "@evil" }]);
  assert.ok(inj.includes("'=HYPERLINK") && inj.includes("'@evil"), "formula-looking text is neutralised on export");
  assert.equal(parseReviewCsv(inj).rows[0].suggestedName, '=HYPERLINK("x")', "and restored on import (stored as typed)");
  const html = renderReviewHtml("test-co", [{ ...rows[0], suggestedName: "<script>alert(1)</script>" }], "now");
  assert.ok(!html.includes("<script>alert") && html.includes("&lt;script&gt;"), "html escapes values");
}
for (const [text, re] of [["", /First line/], ["#review-sheet,v2,x\n", /First line/], ["#review-sheet,v1,x\nrow,type\n", /header/], ["#review-sheet,v1,x\n" + "row,type,suggested_name,final_name,action,client,location,start_date,end_date,status,sources,notes,extra\n", /header/]] as const) {
  assert.throws(() => parseReviewCsv(text), (e) => e instanceof ReviewSheetError && re.test(e.message), text);
}
assert.throws(() => parseReviewCsv("x".repeat(1024 * 1024 + 1)), /larger than/);

// ---- plan ----
const row = (o: Partial<SheetRow>): SheetRow => ({ row: "c01", type: "client", suggestedName: "", finalName: "", action: "add", client: "", location: "", startDate: "", endDate: "", status: "new", sources: "", notes: "", ...o });
const sheet = (rs: SheetRow[]): ParsedSheet => ({ company: "test-co", rows: rs });
const NOW = new Date("2026-12-04T12:00:00Z");
const empty: Existing = { clients: [], projects: [] };
{
  const ok = buildPlan(sheet([
    row({ row: "c01", suggestedName: "Alpha Co" }),
    row({ row: "c02", suggestedName: "Beta Co", finalName: "Beta Company" }),
    row({ row: "c03", suggestedName: "Alfa Co", action: "merge:c01" }),
    row({ row: "c04", suggestedName: "Held Co", action: "hold" }),
    row({ row: "c05", suggestedName: "Skip Co", action: "skip" }),
    row({ row: "p01", type: "project", suggestedName: "Pit A", client: "c01", location: "North", startDate: "2026-12-01", endDate: "2026-12-02", status: "new" }),
    row({ row: "p02", type: "project", suggestedName: "Pit B", client: "beta company", location: "South", startDate: "2027-01-05" }),
    row({ row: "p03", type: "project", suggestedName: "Pit C", client: "c03", location: "East", startDate: "2026-01-01" }),
    row({ row: "p04", type: "project", suggestedName: "Pit D", client: "c04", action: "skip" }),
    row({ row: "r01", type: "rig", suggestedName: "Rig 1" }),
    row({ row: "r02", type: "rig", suggestedName: "Rig 2", action: "skip" })
  ]), empty, NOW);
  assert.deepEqual(ok.errors, []);
  assert.deepEqual(ok.clientsToAdd.map((c) => c.name), ["Alpha Co", "Beta Company"], "final_name wins; the merge row creates nothing");
  assert.deepEqual(ok.projectsToAdd.map((p) => [p.name, p.client.kind === "new" ? p.client.row : p.client.kind]), [["Pit A", "c01"], ["Pit B", "c02"], ["Pit C", "c01"]], "a merged client row resolves to its target");
  assert.deepEqual(ok.merged.map((m) => m.row), ["c03"]);
  assert.deepEqual(ok.held.map((h) => [h.row, h.type]), [["c04", "client"], ["r01", "rig"]], "rigs are always held");
  assert.equal(ok.skipped.length, 3);
}
{
  const ex2: Existing = { clients: [{ id: "cl_9", name: "Alpha Co" }], projects: [{ id: "pr_9", name: "Pit A", clientId: "cl_9", location: "N", startDate: new Date("2026-12-01"), endDate: null }] };
  // Dec 4 §3: the stored project matches the sheet values, so it is unchanged (a differing value would be a correction; see test-audited-replace-lib).
  const p = buildPlan(sheet([
    row({ row: "c01", suggestedName: "ALPHA co" }),
    row({ row: "p01", type: "project", suggestedName: "pit a", client: "c01", location: "N", startDate: "2026-12-01" }),
    row({ row: "p02", type: "project", suggestedName: "Pit Z", client: "Alpha Co", location: "N", startDate: "2026-12-01" })
  ]), ex2, NOW);
  assert.deepEqual(p.errors, []);
  assert.deepEqual([p.clientsToAdd.length, p.projectsToAdd.map((x) => x.name)], [0, ["Pit Z"]], "re-running adds only what is missing");
  assert.deepEqual(p.exists.map((e) => e.row), ["c01", "p01"]);
  assert.equal(p.projectsToAdd[0].client.kind, "existing");
}
{
  const bad = buildPlan(sheet([
    row({ row: "c01", suggestedName: "Alpha Co", action: "review" }),
    row({ row: "c02", suggestedName: "" }),
    row({ row: "c03", suggestedName: "Dup Co" }),
    row({ row: "c04", suggestedName: "dup co" }),
    row({ row: "c05", suggestedName: "Bad\nName" }),
    row({ row: "c06", suggestedName: "X".repeat(201) }),
    row({ row: "c07", suggestedName: "Q", action: "delete" }),
    row({ row: "c08", suggestedName: "M", action: "merge:c99" }),
    row({ row: "c09", suggestedName: "M2", action: "merge:p01" }),
    row({ row: "p01", type: "project", suggestedName: "No Client", location: "L", startDate: "2026-12-01" }),
    row({ row: "p02", type: "project", suggestedName: "Ghost Client", client: "Nobody", location: "L", startDate: "2026-12-01" }),
    row({ row: "p03", type: "project", suggestedName: "No Loc", client: "c03", startDate: "2026-12-01" }),
    row({ row: "p04", type: "project", suggestedName: "Bad Date", client: "c03", location: "L", startDate: "2026-02-30" }),
    row({ row: "p05", type: "project", suggestedName: "No Date", client: "c03", location: "L" }),
    row({ row: "p06", type: "project", suggestedName: "End Early", client: "c03", location: "L", startDate: "2026-05-02", endDate: "2026-05-01" }),
    row({ row: "p07", type: "project", suggestedName: "Far Future", client: "c03", location: "L", startDate: "2040-01-01" }),
    row({ row: "p08", type: "project", suggestedName: "Weak", client: "c03", location: "L", startDate: "2026-12-01", status: "needs-name" }),
    row({ row: "p09", type: "project", suggestedName: "Pa", client: "c03", location: "L", startDate: "2026-12-01" }),
    row({ row: "p10", type: "project", suggestedName: "PA", client: "c03", location: "L", startDate: "2026-12-01" }),
    row({ row: "p11", type: "project", suggestedName: "Held Client", client: "c11", location: "L", startDate: "2026-12-01" }),
    row({ row: "c11", suggestedName: "On Hold Co", action: "hold" }),
    row({ row: "p12", type: "project", suggestedName: "Missing Row", client: "c77", location: "L", startDate: "2026-12-01" }),
    row({ row: "c03", suggestedName: "Dup Co" }),
    row({ row: "x01", type: "client", suggestedName: "Bad id" }),
    row({ row: "p13", type: "client", suggestedName: "Prefix Mismatch" }),
    row({ row: "r09", type: "widget", suggestedName: "W" })
  ]), empty, NOW);
  const msg = (r: string) => bad.errors.filter((e) => e.row === r).map((e) => e.message).join(" | ");
  assert.match(msg("c01"), /still 'review'/);
  assert.match(msg("c02"), /empty/);
  assert.match(msg("c03"), /duplicate row id/);
  assert.match(msg("c04"), /same as row c03|same as row c01/);
  assert.match(msg("c05"), /control character/);
  assert.match(msg("c06"), /longer than 200/);
  assert.match(msg("c07"), /action must be/);
  assert.match(msg("c08"), /not on the sheet/);
  assert.match(msg("c09"), /is a project/);
  assert.match(msg("p01"), /client is required/);
  assert.match(msg("p02"), /not found/);
  assert.match(msg("p04"), /real date/);
  assert.match(msg("p05"), /start_date/);
  assert.match(msg("p06"), /end_date is before/);
  assert.match(msg("p07"), /outside/);
  assert.match(msg("p08"), /weak guess/);
  assert.match(msg("p10"), /same as row p09/);
  assert.match(msg("p11"), /is held/);
  assert.match(msg("p12"), /not a client row/);
  assert.match(msg("x01"), /row id must look like/);
  assert.match(msg("p13"), /prefix does not match/);
  assert.match(msg("r09"), /row id|type must be/);
  assert.ok(bad.errors.every((e) => !/Dup Co|On Hold Co|Nobody/.test(e.message)), "row errors name the row and the problem, not the customer's text");
}
{
  const noLoc = buildPlan(sheet([row({ row: "c01", suggestedName: "A Co" }), row({ row: "p01", type: "project", suggestedName: "P", client: "c01", startDate: "2026-12-01" })]), empty, NOW);
  assert.match(noLoc.errors.map((e) => e.message).join("|"), /location is empty|location .*required/);
}

// ---- CLI args, target guard, off-repo paths ----
assert.deepEqual(parseSeedArgs(["import", "--company=Test-Co", "--sheet=/x/a.csv"]), { command: "import", company: "test-co", sheet: "/x/a.csv", execute: false, actor: null, signOff: null });
assert.throws(() => parseSeedArgs(["import", "--company=test-co", "--sheet=a", "--execute"]), /needs --actor/);
assert.throws(() => parseSeedArgs(["import", "--company=test-co", "--sheet=a", "--actor=a@b.c"]), /only apply with --execute/);
assert.throws(() => parseSeedArgs(["import", "--company=test-co", "--sheet=a", "--execute", "--actor=a@b.c", "--sign-off=xyz"]), /12 lowercase hex/);
assert.deepEqual(parseSeedArgs(["import", "--company=test-co", "--sheet=a", "--execute", "--actor=a@b.c", "--sign-off=0123456789ab"]).command, "import");
assert.throws(() => parseSeedArgs(["import", "--company=test-co"]), /--sheet/);
assert.throws(() => parseSeedArgs(["import", "--sheet=a"]), /--company/);
assert.throws(() => parseSeedArgs(["import", "--company=test-co", "--sheet=a", "--wat=1"]), /not valid for import/);
assert.throws(() => parseSeedArgs(["extract", "--company=test-co", "--out=/x"]), /--input/);
assert.throws(() => parseSeedArgs(["extract", "--company=test-co", "--input=a.xlsx", "--out=/x", "--execute"]), /not valid for extract/);
assert.throws(() => parseSeedArgs(["nope"]), /Unknown or missing command/);
assert.throws(() => assertSeedTarget({ DATABASE_URL: "postgresql://u@127.0.0.1:5432/x", VERCEL_ENV: "production" }), /production environment/);
assert.throws(() => assertSeedTarget({ DATABASE_URL: "postgresql://u@db.remote.example.invalid/x" }), /GEOFIELDS_PROD_DB_HOSTS is not set/, "an unidentified remote host fails closed");
assert.throws(() => assertSeedTarget({ DATABASE_URL: "postgresql://u@db.remote.example.invalid/x", GEOFIELDS_PROD_DB_HOSTS: "db.remote.example.invalid" }), /production database host/);
assert.throws(() => assertSeedTarget({}), /DATABASE_URL is not set/);
assert.doesNotThrow(() => assertSeedTarget({ DATABASE_URL: "postgresql://u@127.0.0.1:5432/x" }));
{
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "seed-off-"));
  try {
    assert.throws(() => assertOffRepo(path.join(process.cwd(), "customer.xlsx"), "A file"), /inside the repository/);
    assert.throws(() => assertOffRepo(path.join(process.cwd(), "nope", "deep", "x.csv"), "A file"), /inside the repository/);
    const link = path.join(dir, "link");
    fs.symlinkSync(process.cwd(), link);
    assert.throws(() => assertOffRepo(path.join(link, "x.csv"), "A file"), /inside the repository/, "a symlink into the repo is still the repo");
    assert.doesNotThrow(() => assertOffRepo(path.join(dir, "x.csv"), "A file"));
    const out = path.join(dir, "out.csv");
    writeNewPrivateFile(out, "a");
    assert.equal(fs.statSync(out).mode & 0o777, 0o600);
    assert.throws(() => writeNewPrivateFile(out, "b"), /EEXIST/, "never overwrites");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
// ---- Wave 2 fix batch: one test per finding (Sentinel SF1, SF2; Scout F3, F5, F6) ----
// SF1: the HTML view keeps the leading apostrophe on a value a spreadsheet would run as a formula (it used to undo it).
{
  const formulaRows = [row({ row: "c01", type: "client", suggestedName: "=HYPERLINK(\"http://x.invalid\")", finalName: "@evil", client: "+1", location: "-2", notes: "\tTab" }), row({ row: "c02", suggestedName: "Plain Co" })];
  const html = renderReviewHtml("test-co", formulaRows, "2026-12-04T00:00:00Z");
  const cellsOf = [...html.matchAll(/<td>([\s\S]*?)<\/td>/g)].map((m) => m[1]);
  for (const trigger of ["=HYPERLINK", "@evil", "+1", "-2", "\tTab"]) {
    const hit = cellsOf.find((c) => c.includes(trigger.replace(/"/g, "&quot;")) || c.includes(trigger));
    assert.ok(hit, `${trigger}: shown`);
    assert.ok(hit!.startsWith("&#39;"), `${trigger}: HTML cell keeps its leading apostrophe (got ${JSON.stringify(hit!.slice(0, 12))})`);
  }
  assert.ok(cellsOf.includes("Plain Co"), "ordinary text is not changed");
  assert.ok(!/<td>[=+\-@\t]/.test(html), "no cell starts with a formula trigger");
  // The CSV is still the round-trip format: apostrophes come off on import only.
  assert.equal(parseReviewCsv(renderReviewCsv("test-co", formulaRows)).rows[0].finalName, "@evil");
}
// SF2: a single-quoted TargetMode='External' is refused like the double-quoted form; single-quoted hyperlinks are still tolerated.
{
  const rel = (attrsText: string) => ({ "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships><Relationship ${attrsText}/></Relationships>` });
  throwsXlsx(buildXlsx(goodSheets, { extraParts: rel(`Id='x' Type='http://x/oleObject' Target='file:///etc/passwd' TargetMode='External'`) }), /external relationship/);
  throwsXlsx(buildXlsx(goodSheets, { extraParts: rel(`Id="x" Type='http://x/image' Target="http://x.invalid/a.png" TargetMode='external'`) }), /external relationship/);
  throwsXlsx(buildXlsx(goodSheets, { extraParts: rel(`TargetMode = 'External' Id='x' Type='http://x/image' Target='http://x.invalid'`) }), /external relationship/);
  assert.doesNotThrow(() => readXlsxBuffer(buildXlsx(goodSheets, { extraParts: rel(`Id='h' Type='http://x/relationships/hyperlink' Target='https://example.invalid/' TargetMode='External'`) })));
}
// F3: a remote host is refused unless it is local or named in GEOFIELDS_SEED_ALLOWED_HOSTS, even when it is not on the production list.
{
  const remote = "ep-fake-qa-33333333.example.neon.tech";
  const prod = { GEOFIELDS_PROD_DB_HOSTS: "ep-fake-alpha-00000000.example.neon.tech" };
  const refused = (env: Record<string, string | undefined>) => assert.throws(() => assertSeedTarget(env), (e: Error) => /not a local host and is not named in GEOFIELDS_SEED_ALLOWED_HOSTS/.test(e.message) && !e.message.includes(remote));
  refused({ DATABASE_URL: `postgresql://u@${remote}/qa`, ...prod });
  refused({ DATABASE_URL: `postgresql://u@${remote}/qa`, ...prod, GEOFIELDS_SEED_ALLOWED_HOSTS: "some-other-host.example.invalid" });
  refused({ DATABASE_URL: `postgresql://u@${remote}/qa`, ...prod, GEOFIELDS_SEED_ALLOWED_HOSTS: "example.neon.tech" });
  refused({ DATABASE_URL: "postgresql://u@127.0.0.1/qa", DATABASE_URL_UNPOOLED: `postgresql://u@${remote}/qa`, ...prod });
  assert.doesNotThrow(() => assertSeedTarget({ DATABASE_URL: `postgresql://u@${remote}/qa`, ...prod, GEOFIELDS_SEED_ALLOWED_HOSTS: ` other.example.invalid , ${remote.toUpperCase()} ` }), "listed, exact host, case-insensitive");
  assert.doesNotThrow(() => assertSeedTarget({ DATABASE_URL: "postgresql://u@localhost/qa", ...prod }), "local needs no list");
  // The production list still wins over the allow-list.
  assert.throws(() => assertSeedTarget({ DATABASE_URL: `postgresql://u@${remote}/qa`, GEOFIELDS_PROD_DB_HOSTS: remote, GEOFIELDS_SEED_ALLOWED_HOSTS: remote }), /production database host/);
}
// F5: macro sheets, data connections, dialog sheets, custom UI, a lone VBA signature, duplicate entry names (and the same by content type or relationship type).
{
  for (const part of ["xl/macrosheets/sheet1.xml", "xl/connections.xml", "xl/dialogsheets/sheet1.xml", "customUI/customUI.xml", "customUI/customUI14.xml", "xl/vbaProjectSignature.bin", "vbaProjectSignature.bin", "xl/vbaData.xml", "XL/MacroSheets/Sheet1.xml"]) {
    throwsXlsx(buildXlsx(goodSheets, { extraParts: { [part]: "x" } }), /macros|macro sheets|data connections|custom UI/);
  }
  throwsXlsx(buildXlsx(goodSheets, { contentTypeExtra: `<Override PartName="/xl/m.xml" ContentType="application/vnd.ms-excel.macrosheet+xml"/>` }), /macro/);
  throwsXlsx(buildXlsx(goodSheets, { contentTypeExtra: `<Override PartName="/xl/c.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.connections+xml"/>` }), /data connections/);
  throwsXlsx(buildXlsx(goodSheets, { contentTypeExtra: `<Override PartName="/xl/d.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.dialogsheet+xml"/>` }), /macro|data connections/);
  throwsXlsx(buildXlsx(goodSheets, { extraParts: { "_rels/.rels": `<Relationships><Relationship Id="u" Type="http://schemas.microsoft.com/office/2006/relationships/ui/extensibility" Target="docs/ui.xml"/></Relationships>` } }), /custom UI|relationship/);
  throwsXlsx(buildXlsx(goodSheets, { extraParts: { "xl/_rels/other.xml.rels": `<Relationships><Relationship Id="m" Type="http://schemas.microsoft.com/office/2006/relationships/xlMacrosheet" Target="m.xml"/></Relationships>` } }), /macro/);
  // Duplicate names, including a different case.
  const good = buildXlsx(goodSheets);
  const parts = (() => {
    // Rebuild the same workbook as a part list, then repeat one part.
    const out: Array<{ name: string; data: Buffer }> = [];
    const dir = zipEntries(good);
    for (const e of dir) out.push(e);
    return out;
  })();
  throwsXlsx(zip([...parts, { name: parts[0].name, data: parts[0].data }]), /two entries with the same name/);
  throwsXlsx(zip([...parts, { name: "XL/WORKBOOK.XML", data: Buffer.from("<workbook/>") }]), /two entries with the same name/);
  assert.doesNotThrow(() => readXlsxBuffer(zip(parts)), "the same parts without a repeat still read");
  assert.doesNotThrow(() => readXlsxBuffer(good));
}
// F6: a rig row that is still 'review' or has an unknown action blocks the import; known actions still hold or skip it, and nothing creates a rig.
{
  const plan = (rigRows: SheetRow[]) => buildPlan(sheet([row({ row: "c01", suggestedName: "Rig Test Co" }), ...rigRows]), { clients: [], projects: [] }, new Date("2026-12-04T00:00:00Z"));
  const blocked = plan([row({ row: "r01", type: "rig", suggestedName: "Rig A", action: "review" })]);
  assert.deepEqual(blocked.errors.map((e) => e.row), ["r01"]);
  assert.match(blocked.errors[0].message, /rig action is still 'review'/);
  const unknown = plan([row({ row: "r01", type: "rig", suggestedName: "Rig A", action: "maybe" }), row({ row: "r02", type: "rig", suggestedName: "Rig B", action: "" })]);
  assert.deepEqual(unknown.errors.map((e) => e.row), ["r01", "r02"]);
  assert.match(unknown.errors[0].message, /action must be add, skip, hold, merge:<row> or review \(got "maybe"\)/);
  for (const [action, bucket] of [["add", "held"], ["hold", "held"], ["merge:c01", "held"], ["skip", "skipped"]] as const) {
    const ok = plan([row({ row: "r01", type: "rig", suggestedName: "Rig A", action })]);
    assert.deepEqual(ok.errors, [], action);
    assert.equal(ok[bucket].filter((r) => r.type === "rig").length, 1, `${action} -> ${bucket}`);
    assert.equal(ok.clientsToAdd.length + ok.projectsToAdd.length, 1, "no rig is ever planned for creation");
  }
}

console.log("seed-master lib passed: labels, CSV and injection handling; hardened xlsx reader (caps, macros, links, entities, formulas); extractor; review sheet round trip; plan rules; CLI guard and off-repo paths");
// Fix batch (Dec 4): the seed CLI needs DATABASE_URL itself in the environment (a .env-only value is not seen by the guard but is used by Prisma).
assert.throws(() => assertSeedTarget({ POSTGRES_URL: "postgresql://u:p@127.0.0.1:5432/geofields_qa" }), /DATABASE_URL is not set in the process environment/);
assert.throws(() => assertSeedTarget({}), /DATABASE_URL/);
assertSeedTarget({ DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/geofields_qa" });
