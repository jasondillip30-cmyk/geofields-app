// Post-launch: pack / move / set-up hours and standby hours billed automatically from the daily drilling report (src/lib/billing/operational-lines.ts), pure part.
// SYNTHETIC data only, no database (routes on Postgres: test-mc-setup-standby-billing-db).
import assert from "node:assert/strict";
import fs from "node:fs";

import { deriveOperationalLines, parseSetupHours, parseStandbyHours, priceReportWithOperationalHours, reviewFlagsToStore, withoutDerivedOperationalLines } from "../src/lib/billing/operational-lines";
import { priceReportBillable, unpricedFlags, type ReportRateRow } from "../src/lib/billing/report-billable";

const rate = (o: Partial<ReportRateRow> = {}): ReportRateRow => ({ itemCode: "SETUP_HOURS", unit: "hour", unitRate: 50, effectiveFrom: null, effectiveTo: null, originalCurrency: null, fxRate: null, ...o });
const price = (o: Partial<Parameters<typeof priceReportWithOperationalHours>[0]> = {}) => priceReportWithOperationalHours({
  reportDate: "2026-03-15", projectStart: "2020-01-01", lines: [], rates: [rate(), rate({ itemCode: "STANDBY_HOURS", unitRate: 30.25 })], metres: 0, contractRatePerM: 0, hours: { setupHours: 2, standbyHours: 3 }, ...o
});
const lineOf = (p: { lines: Array<{ itemCode: string }> }, code: string) => p.lines.find((l) => l.itemCode === code);

// ---- priced: hours x the rate in force on the report date, exact half-up cents ----
let p = price();
assert.equal(p.amount, "190.75", "2 h x 50 + 3 h x 30.25");
assert.equal(p.basis, "LINES");
assert.deepEqual([p.noRate, p.unitMismatch, p.held], [[], [], []]);
assert.deepEqual(p.lines, [{ itemCode: "SETUP_HOURS", unit: "hour", quantity: 2 }, { itemCode: "STANDBY_HOURS", unit: "hour", quantity: 3 }]);
assert.equal(price({ hours: { setupHours: 1.5 }, rates: [rate({ unitRate: 33.335 })] }).amount, "50.00", "1.5 h x 33.335 = 50.0025 -> half-up cents");
assert.equal(price({ hours: { setupHours: 0.03 }, rates: [rate({ unitRate: 50 })] }).amount, "1.50", "exact decimals, no float product");
assert.equal(price({ hours: { setupHours: 2, standbyHours: 0 } }).amount, "100.00", "only the hours that were recorded bill");
assert.deepEqual(price({ hours: {} }).lines, [], "no hours, no line");
assert.deepEqual(price({ hours: {} }), { amount: "0.00", basis: "NONE", noRate: [], unitMismatch: [], held: [], moveUnbilled: [], lines: [] }, "no hours and no other line: the legacy contract fallback on 0 m");

// ---- older names a project may already use (PACK_MOVE_SET, STANDBY) price too; when both names are in force the canonical SETUP_HOURS / STANDBY_HOURS wins ----
p = price({ rates: [rate({ itemCode: "STANDBY", unitRate: 31 }), rate({ itemCode: "PACK_MOVE_SET", unitRate: 45 })] });
assert.equal(p.amount, "183.00");
assert.deepEqual(p.lines.map((l) => l.itemCode), ["PACK_MOVE_SET", "STANDBY"]);
p = price({ rates: [rate({ itemCode: "STANDBY", unitRate: 31 }), rate({ itemCode: "PACK_MOVE_SET", unitRate: 45 }), rate({ itemCode: "STANDBY_HOURS", unitRate: 30.25 }), rate({ itemCode: "SETUP_HOURS", unitRate: 50 })] });
assert.deepEqual([p.amount, p.lines.map((l) => l.itemCode)], ["190.75", ["SETUP_HOURS", "STANDBY_HOURS"]], "canonical names win, no double billing");

// ---- F-SS1 (Scout 75c73e0): rig moves AND set-up hours on one report bill twice -> with a SETUP_HOURS rate in force the per-move line is not billed ----
{
  const meter = rate({ itemCode: "METER_DRILLED", unit: "meter", unitRate: 100 });
  const perMove = rate({ itemCode: "RIG_MOVE", unit: "move", unitRate: 500 });
  const lines = [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 10 }, { itemCode: "RIG_MOVE", unit: "move", quantity: 1 }];
  const both = priceReportWithOperationalHours({ reportDate: "2026-03-15", projectStart: "2020-01-01", lines, rates: [meter, perMove, rate({ unitRate: 60 })], metres: 10, contractRatePerM: 0, hours: { setupHours: 2 } });
  assert.equal(both.amount, "1120.00", "10 m x 100 + 2 h x 60; the per-move line (1 x 500) is NOT billed on top (was 1620.00)");
  assert.deepEqual(both.lines.map((l) => l.itemCode), ["METER_DRILLED", "SETUP_HOURS"], "the stored lines drop the per-move line too");
  assert.equal(priceReportWithOperationalHours({ reportDate: "2026-03-15", projectStart: "2020-01-01", lines: [...lines.slice(0, 1), { itemCode: "RIG_MOVES", unit: "move", quantity: 1 }], rates: [meter, perMove, rate({ unitRate: 60 })], metres: 10, contractRatePerM: 0, hours: { setupHours: 2 } }).amount, "1120.00", "the guided form's RIG_MOVES spelling is the same line");
  assert.equal(priceReportWithOperationalHours({ reportDate: "2026-03-15", projectStart: "2020-01-01", lines, rates: [meter, perMove, rate({ itemCode: "PACK_MOVE_SET", unitRate: 60 })], metres: 10, contractRatePerM: 0, hours: { setupHours: 2 } }).amount, "1120.00", "an older PACK_MOVE_SET hour rate counts as the hours rate");
  // a project that has ONLY a per-move rate keeps billing moves; the rule needs the hours rate IN FORCE on the report date
  assert.equal(priceReportWithOperationalHours({ reportDate: "2026-03-15", projectStart: "2020-01-01", lines, rates: [meter, perMove], metres: 10, contractRatePerM: 0, hours: { setupHours: 0 } }).amount, "1500.00", "per-move rate only: 10 m + 1 move still bills");
  assert.equal(priceReportWithOperationalHours({ reportDate: "2026-03-15", projectStart: "2020-01-01", lines, rates: [meter, perMove, rate({ unitRate: 60, effectiveFrom: "2026-04-01" })], metres: 10, contractRatePerM: 0, hours: { setupHours: 2 } }).amount, "1500.00", "a SETUP_HOURS rate that starts after the report date is not in force: the per-move line keeps billing (hours: no rate, REVIEW)");
  assert.deepEqual(priceReportWithOperationalHours({ reportDate: "2026-03-15", projectStart: "2020-01-01", lines, rates: [meter, perMove, rate({ unitRate: 60, effectiveFrom: "2026-04-01" })], metres: 10, contractRatePerM: 0, hours: { setupHours: 2 } }).noRate, ["SETUP_HOURS"]);
  // a stored report re-priced with PATCH-without-lines logic: the stored RIG_MOVE line is filtered the same way
  assert.equal(priceReportWithOperationalHours({ reportDate: "2026-03-15", projectStart: "2020-01-01", lines, rates: [meter, perMove, rate({ unitRate: 60 })], metres: 10, contractRatePerM: 0, hours: { setupHours: 1 } }).amount, "1060.00", "1 h x 60 + 10 m x 100");
}

// ---- F-SS7 (Scout): a move with NO set-up hours while a SETUP_HOURS rate is in force bills nothing and goes to REVIEW, never a silent 0 ----
{
  const meter = rate({ itemCode: "METER_DRILLED", unit: "meter", unitRate: 100 });
  const perMove = rate({ itemCode: "RIG_MOVE", unit: "move", unitRate: 500 });
  const lines = [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 10 }, { itemCode: "RIG_MOVE", unit: "move", quantity: 1 }];
  const run = (o: Partial<Parameters<typeof priceReportWithOperationalHours>[0]>) => priceReportWithOperationalHours({ reportDate: "2026-03-15", projectStart: "2020-01-01", lines, rates: [meter, perMove, rate({ unitRate: 60 })], metres: 10, contractRatePerM: 0, hours: { setupHours: 0 }, ...o });
  const q = run({});
  assert.deepEqual([q.amount, q.moveUnbilled], ["1000.00", ["RIG_MOVE"]], "0 set-up hours: the move is not billed and is flagged");
  assert.ok(reviewFlagsToStore({ noRate: [], unitMismatch: [], held: [], moveUnbilled: ["RIG_MOVE"] }), "a flag with only moveUnbilled is stored (not dropped as nothing to review)");
  assert.equal(reviewFlagsToStore({ noRate: [], unitMismatch: [], held: [], moveUnbilled: [] }), null, "no flag, nothing stored");
  assert.deepEqual(run({ hours: {} }).moveUnbilled, ["RIG_MOVE"], "hours omitted = 0");
  assert.deepEqual(run({ hours: { setupHours: "" } }).moveUnbilled, ["RIG_MOVE"], "blank = 0");
  assert.deepEqual(run({ lines: lines.slice(0, 1), rigMoves: 1 }).moveUnbilled, ["RIG_MOVE"], "a recorded move count with no per-move line is flagged too");
  assert.deepEqual(run({ lines: [lines[0], { ...lines[1], quantity: 0 }] }).moveUnbilled, [], "a per-move line of 0 is no move");
  assert.deepEqual(run({ hours: { setupHours: 2 } }).moveUnbilled, [], "with set-up hours the hours bill the move: no review");
  assert.deepEqual(run({ rates: [meter, perMove] }).moveUnbilled, [], "no SETUP_HOURS rate: the per-move line bills, nothing to review");
  assert.equal(run({ rates: [meter, perMove] }).amount, "1500.00");
  assert.deepEqual(run({ rates: [meter, perMove, rate({ unitRate: 60, effectiveFrom: "2026-04-01" })] }).moveUnbilled, [], "a SETUP_HOURS rate that starts later is not in force: the move bills, no review");
  assert.deepEqual(run({ lines: lines.slice(0, 1) }).moveUnbilled, [], "no move recorded: no review");
  const flagged = unpricedFlags(q);
  assert.deepEqual(flagged.moveUnbilled, ["RIG_MOVE"], "unpricedFlags carries it to the echo, the audit row and the list");
  assert.equal("moveUnbilled" in unpricedFlags(run({ hours: { setupHours: 2 } })), false, "and omits it when empty (old shape unchanged)");
  assert.match(fs.readFileSync("src/app/drilling-reports/drilling-reports-page-utils.tsx", "utf8"), /flags\.moveUnbilled\?\.length\) parts\.push\("a rig move was recorded but is not billed/, "the Needs review line explains it");
}



// ---- missing rate goes to REVIEW: listed, adds nothing, never priced from another date or the contract rate ----
p = price({ rates: [rate()] }); // no STANDBY_HOURS line at all
assert.deepEqual([p.amount, p.noRate], ["100.00", ["STANDBY_HOURS"]], "standby has no rate: REVIEW, the setup line still prices");
assert.equal(lineOf(p, "STANDBY_HOURS"), undefined, "an unpriceable line is not stored as if it were billed");
p = price({ rates: [] });
assert.deepEqual([p.amount, p.noRate], ["0.00", ["SETUP_HOURS", "STANDBY_HOURS"]], "no rates at all: both are REVIEW (0.00 comes with the flag, it is not a silent 0)");
p = price({ rates: [], metres: 10, contractRatePerM: 7.77 });
assert.deepEqual([p.amount, p.basis, p.noRate], ["77.70", "CONTRACT", ["SETUP_HOURS", "STANDBY_HOURS"]], "contract-only project: metres still bill by the contract rate, the hours are flagged, never priced at it");
p = price({ rates: [rate({ effectiveFrom: "2026-04-01" }), rate({ itemCode: "STANDBY_HOURS", effectiveFrom: "2026-01-01", effectiveTo: "2026-02-28" })] });
assert.deepEqual([p.amount, p.noRate], ["0.00", ["SETUP_HOURS", "STANDBY_HOURS"]], "starts later / ended earlier: no rate in force on the date");
p = price({ rates: [rate({ isActive: false }), rate({ itemCode: "STANDBY_HOURS", isActive: false })] });
assert.deepEqual([p.amount, p.noRate], ["0.00", ["SETUP_HOURS", "STANDBY_HOURS"]], "an inactive line never prices");
assert.equal(price({ hours: { setupHours: 0, standbyHours: 0 }, rates: [] }).noRate.length, 0, "no hours, nothing to review");

// ---- rate change mid-project: a report prices at the rate in force on ITS date ----
const history = [rate({ unitRate: 50 }), rate({ unitRate: 60, effectiveFrom: "2026-04-01" }), rate({ itemCode: "STANDBY_HOURS", unitRate: 30 }), rate({ itemCode: "STANDBY_HOURS", unitRate: 36, effectiveFrom: "2026-04-01" })];
for (const [d, want] of [["2026-03-31", "190.00"], ["2026-04-01", "228.00"], ["2026-12-31", "228.00"], ["2020-01-01", "190.00"]] as const) {
  assert.equal(price({ reportDate: d, rates: history }).amount, want, `rates in force on ${d}`);
}
assert.equal(price({ reportDate: new Date("2026-03-31T00:00:00Z"), rates: history }).amount, "190.00", "a Date works like its ISO day");
assert.deepEqual(deriveOperationalLines({ reportDate: "2026-04-01", projectStart: "2020-01-01", rates: history, hours: { setupHours: 1 } }).lines, [{ itemCode: "SETUP_HOURS", unit: "hour", quantity: 1 }]);

// ---- unit and held rules are the ones every other line has ----
p = price({ rates: [rate({ unit: "day" }), rate({ itemCode: "STANDBY_HOURS", unit: "hour", unitRate: 30 })] });
assert.deepEqual([p.amount, p.unitMismatch], ["90.00", ["SETUP_HOURS"]], "a per-day rate is never priced as hours: unit-mismatch REVIEW");
p = price({ rates: [rate({ unit: "hr" }), rate({ itemCode: "STANDBY_HOURS", unit: "hours", unitRate: 30 })] });
assert.equal(p.amount, "190.00", "hr / hours are hours");
p = price({ rates: [rate({ originalCurrency: "TZS", fxRate: null }), rate({ itemCode: "STANDBY_HOURS", unitRate: 30 })] });
assert.deepEqual([p.amount, p.basis, p.held], ["0.00", "NONE", ["SETUP_HOURS"]], "a held (non-USD, no FX) rate leaves the whole report unpriced, like every other line");
p = price({ rates: [rate({ originalCurrency: "TZS", fxRate: "2500" as never, unitRate: 20 }), rate({ itemCode: "STANDBY_HOURS", unitRate: 30 })] });
assert.equal(p.amount, "130.00", "a booked FX rate prices");
// held with no other line (hours-only path) is also unpriced
p = price({ rates: [rate({ originalCurrency: "TZS" })], hours: { setupHours: 2 }, metres: 10, contractRatePerM: 7.77 });
assert.deepEqual([p.amount, p.basis, p.held], ["0.00", "NONE", ["SETUP_HOURS"]]);

// ---- the hours add to the other lines; a report with hours is never priced WORSE than without them ----
const meter = rate({ itemCode: "METER_DRILLED", unit: "meter", unitRate: 100 });
p = price({ rates: [meter, rate()], lines: [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 10 }], hours: { setupHours: 2 }, metres: 10 });
assert.equal(p.amount, "1100.00");
p = price({ rates: [meter, rate()], lines: [], hours: { setupHours: 2 }, metres: 10, contractRatePerM: 7.77 });
assert.deepEqual([p.amount, p.basis], ["177.70", "LINES"], "no other line: contract metres 77.70 + 2 h x 50");
assert.equal(price({ rates: [meter, rate()], lines: [], hours: {}, metres: 10, contractRatePerM: 7.77 }).amount, "77.70", "same report without hours: the legacy fallback");

// ---- the server owns the line when the report has hours; with 0 hours an explicit line stays as sent ----
p = price({ lines: [{ itemCode: "STANDBY_HOURS", unit: "hour", quantity: 99 }], hours: { standbyHours: 3 } });
assert.equal(p.amount, "90.75", "a stale client STANDBY_HOURS 99 h is replaced by the report's 3 h");
assert.deepEqual(p.lines, [{ itemCode: "STANDBY_HOURS", unit: "hour", quantity: 3 }]);
p = price({ lines: [{ itemCode: "STANDBY_HOURS", unit: "hour", quantity: 2 }], hours: { standbyHours: 0 } });
assert.equal(p.amount, "60.50", "0 standby hours recorded: an explicitly sent line is honoured as before");
assert.deepEqual(withoutDerivedOperationalLines([{ itemCode: "standby" }, { itemCode: "SETUP_HOURS" }, { itemCode: "METER_DRILLED" }], { standbyHours: 1, setupHours: 0 }), [{ itemCode: "SETUP_HOURS" }, { itemCode: "METER_DRILLED" }]);

// ---- before the project start: unpriced and flagged once, no extra REVIEW noise ----
p = price({ reportDate: "2019-12-31" });
assert.deepEqual([p.amount, p.basis, p.beforeProjectStart, p.noRate], ["0.00", "NONE", true, []]);

// ---- stored flags ----
assert.equal(reviewFlagsToStore({ noRate: [], unitMismatch: [], held: [] }), null, "nothing to review: NULL");
assert.deepEqual(reviewFlagsToStore({ noRate: ["STANDBY_HOURS"], unitMismatch: [], held: [] }), { noRate: ["STANDBY_HOURS"], unitMismatch: [], held: [] });
assert.deepEqual(reviewFlagsToStore({ noRate: [], unitMismatch: [], held: [], beforeProjectStart: true }), { noRate: [], unitMismatch: [], held: [], beforeProjectStart: true });
// priceReportBillable itself is untouched by the new module
assert.equal(priceReportBillable({ reportDate: "2026-03-15", projectStart: "2020-01-01", lines: [{ itemCode: "STANDBY_HOURS", unit: "hour", quantity: 2 }], rates: [rate({ itemCode: "STANDBY_HOURS", unitRate: 30.25 })], metres: 0, contractRatePerM: 0 }).amount, "60.50");

// ---- request parsing: absent keeps the stored value; present must be a sane number (never silently 0) ----
assert.deepEqual(parseSetupHours(undefined, 4), { value: 4, error: null });
assert.deepEqual(parseSetupHours(2.5, 0), { value: 2.5, error: null });
assert.deepEqual(parseSetupHours("1.25", 0), { value: 1.25, error: null });
for (const bad of [-1, "-0.5", "x", Number.NaN, Number.POSITIVE_INFINITY, 100000, {}, true]) assert.ok(parseSetupHours(bad as never, 0).error, `refused: ${String(bad)}`);
// F-SS4 / F-SS6 (Scout): blank means 0 for BOTH hour fields, a negative is refused for BOTH (it used to be: setupHours "" = 400, standbyHours "" = 0, standbyHours -2 stored)
for (const blank of ["", "  ", null]) {
  assert.deepEqual(parseSetupHours(blank, 4), { value: 0, error: null }, `set-up hours blank (${JSON.stringify(blank)}) = 0, not the stored value and not an error`);
  assert.deepEqual(parseStandbyHours(blank, 4), { value: 0, error: null }, `standby hours blank (${JSON.stringify(blank)}) = 0`);
}
assert.deepEqual([parseStandbyHours(undefined), parseStandbyHours(undefined, 3), parseStandbyHours("2.5"), parseStandbyHours(0)], [{ value: 0, error: null }, { value: 3, error: null }, { value: 2.5, error: null }, { value: 0, error: null }]);
for (const bad of [-2, "-2", "x", Number.NaN, Number.NEGATIVE_INFINITY, 100000, []]) assert.match(parseStandbyHours(bad as never, 0).error ?? "", /^Standby hours must be a number from 0 to 99999\.$/, `standby refused: ${String(bad)}`);
assert.match(parseSetupHours(-1, 0).error ?? "", /^Set-up hours must be/);
// the entry form uses the same rule (blank = 0, negative refused before anything is sent)
const formSave = fs.readFileSync("src/app/drilling-reports/drilling-reports-page-save.ts", "utf8");
assert.match(formSave, /parseHoursField\(params\.form\.setupHours, 0, "Set-up hours"\)/);
assert.match(formSave, /parseHoursField\(params\.form\.standbyHours, 0, "Standby hours"\)/);
assert.doesNotMatch(formSave, /Number\(params\.form\.(setupHours|standbyHours)\)/, "the form no longer sends Number(text) for the two hour fields");
const postSrc = fs.readFileSync("src/app/api/drilling-reports/route.ts", "utf8");
const patchSrc = fs.readFileSync("src/app/api/drilling-reports/[reportId]/route.ts", "utf8");
for (const [name, src] of [["POST", postSrc], ["PATCH", patchSrc]] as const) {
  assert.match(src, /parseStandbyHours\(body\?\.standbyHours/, `${name} validates standby hours`);
  assert.doesNotMatch(src, /standbyHours: toNumber\(body\?\.standbyHours\)/, `${name} does not store toNumber(standbyHours)`);
}

// ---- wiring: both live routes price through the new helper; guided inputs, the project setup template and the offline form know the code ----
const post = fs.readFileSync("src/app/api/drilling-reports/route.ts", "utf8"), patch = fs.readFileSync("src/app/api/drilling-reports/[reportId]/route.ts", "utf8");
for (const [name, src] of [["POST", post], ["PATCH", patch]] as const) {
  assert.match(src, /priceReportWithOperationalHours\(/, `${name} prices through priceReportWithOperationalHours`);
  assert.doesNotMatch(src, /[^a-zA-Z]priceReportBillable\(/, `${name} no longer calls priceReportBillable directly`);
  assert.match(src, /billingReview: reviewFlagsToStore\(/, `${name} stores the REVIEW flags`);
}
// F-SS8: a PATCH that omits either hour field keeps the stored value for BOTH fields
assert.match(patch, /parseSetupHours\(body\?\.setupHours, existing\.setupHours\)/, "PATCH: omitted set-up hours = stored");
assert.match(patch, /parseStandbyHours\(body\?\.standbyHours, existing\.standbyHours\)/, "PATCH: omitted standby hours = stored (was 0)");
assert.match(post, /parseStandbyHours\(body\?\.standbyHours, 0\)/, "POST: omitted standby hours = 0");
assert.match(fs.readFileSync("src/app/projects/setup/project-setup-types.ts", "utf8"), /itemCode: "SETUP_HOURS"[^}]*unit: "hour"/, "project setup offers the SETUP_HOURS rate (hour)");
assert.match(fs.readFileSync("src/app/projects/setup/project-setup-types.ts", "utf8"), /itemCode: "STANDBY_HOURS"[^}]*unit: "hour"/, "project setup offers the STANDBY_HOURS rate (hour)");
assert.match(fs.readFileSync("public/offline-drilling.html", "utf8"), /name="setupHours"/);
assert.match(fs.readFileSync("public/offline-drilling.js", "utf8"), /setupHours: Number\(fields\.setupHours \|\| 0\)/);

console.log("operational lines lib passed: priced on the report date, missing rate = REVIEW (never silent 0), rate change mid-project, units and held rates, server-owned lines, wiring");
