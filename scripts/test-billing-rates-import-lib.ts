// Wave 2 billing M2 (dec4 spec §2): rates and contract import, pure parts (args, decimals, plan rules, extract, review sheet). SYNTHETIC data only. No database
// (see test-mc-billing-rates-import-db for the writes, sign-off, audit, idempotency and tenant isolation).
import assert from "node:assert/strict";

import { parseRateArgs } from "./lib/rates-import/cli";
import { extractRatesWorkbook } from "./lib/rates-import/extract";
import { buildRatePlan, convertToUsd, decEq, parseDecimal, ratePlanSummary, ratesSignOff, rateUnit } from "./lib/rates-import/plan";
import { buildRateRows, parseRateCsv, RateReviewError, renderRateCsv, renderRateHtml } from "./lib/rates-import/review-sheet";
import type { ContractValues, Existing, RateRow } from "./lib/rates-import/types";
import { buildXlsx } from "./lib/seed-master/xlsx-fixture";
import { readXlsxBuffer } from "./lib/seed-master/xlsx-reader";

// ---- args ----
assert.deepEqual(parseRateArgs(["import", "--company=acme", "--sheet=/tmp/x.csv"]), { command: "import", company: "acme", sheet: "/tmp/x.csv", execute: false, actor: null, signOff: null });
for (const bad of [["import", "--company=acme", "--sheet=/tmp/x.csv", "--execute"], ["import", "--company=acme", "--sheet=/tmp/x.csv", "--actor=a@b.c"], ["import", "--company=acme", "--sheet=/tmp/x.csv", "--execute", "--actor=a@b.c", "--sign-off=XYZ"],
  ["import", "--company=acme", "--sheet=/tmp/x.csv", "--execute=1", "--actor=a@b.c", "--sign-off=0123456789ab"], ["extract", "--company=acme", "--input=a.xlsx"], ["nope"], ["import", "--sheet=/tmp/x.csv"]]) {
  assert.throws(() => parseRateArgs(bad), Error, bad.join(" "));
}
assert.equal(parseRateArgs(["import", "--company=acme", "--sheet=/tmp/x.csv", "--execute", "--actor=a@b.c", "--sign-off=0123456789ab"]).command, "import");

// ---- decimals and units ----
assert.equal(parseDecimal("1,250.5"), "1250.5");
assert.equal(parseDecimal("85"), "85");
// F-M2: normal form, so 70 / 70.0 / 70.00 are one value
assert.deepEqual(["70.00", "70.0", "70", "070.000", "1,250.50", "0.50", "100.00", "0.00", "85.000000", "1.100000"].map((v) => parseDecimal(v)), ["70", "70", "70", "70", "1250.5", "0.5", "100", "0", "85", "1.1"]);
assert.equal(parseDecimal("85.0000000"), null, "7 decimals as written is refused even when the 7th is a zero (the message says up to 6)");
assert.equal(parseDecimal("1.1000001"), null, "more than 6 decimals is refused");
for (const bad of ["", "-1", "1e3", "1.2345678", "abc", "1,25", "0x10", " "]) assert.equal(parseDecimal(bad), null, bad);
assert.ok(decEq("85", 85.0) && decEq("1930.215", 1930.215) && !decEq("85", "85.01"));
assert.equal(convertToUsd("230000", "2300", 6), "100");
assert.equal(convertToUsd("1000", "3", 6), "333.333333");
assert.equal(convertToUsd("2", "3", 6), "0.666667", "half up");
assert.equal(convertToUsd("1", "0", 6), null);
assert.deepEqual([rateUnit("Metres")?.stored, rateUnit("m")?.canon, rateUnit("HRS")?.stored, rateUnit("moves")?.canon, rateUnit("each")?.stored, rateUnit("Shots")?.canon, rateUnit("days")?.canon], ["meter", "m", "hour", "move", "each", "shot", "day"]);
assert.equal(rateUnit("furlong"), null);
assert.equal(rateUnit(""), null);

// ---- plan ----
const CT = (o: Partial<ContractValues> = {}): ContractValues => ({ type: "PER_METER", ratePerM: "0", dayRate: "0", lumpSum: "0", estMetres: "0", estDays: "0", ...o });
const existing = (o: Partial<Existing> = {}): Existing => ({
  projects: [
    { id: "p1", name: "Rate Pit", clientId: "c1", clientName: "Cli A", startDate: "2020-01-01", contract: CT() },
    { id: "p2", name: "Set Pit", clientId: "c1", clientName: "Cli A", startDate: "2020-01-01", contract: CT({ ratePerM: "50", estMetres: "1000" }) },
    { id: "p3", name: "Twin Pit", clientId: "c1", clientName: "Cli A", startDate: "2020-01-01", contract: CT() },
    { id: "p4", name: "Twin Pit", clientId: "c2", clientName: "Cli B", startDate: "2020-01-01", contract: CT() }
  ],
  rates: [], ...o
});
const R = (o: Partial<RateRow> = {}): RateRow => ({
  row: "r0001", source: "f/s!R6", kind: "rate", project: "Rate Pit", client: "", itemCode: "METER_DRILLED", label: "", unit: "m", rate: "85", currency: "", effectiveFrom: "", effectiveTo: "", stage: "", depthFrom: "", depthTo: "",
  contractType: "", ratePerM: "", dayRate: "", lumpSum: "", estMetres: "", estDays: "", action: "add", status: "ready", notes: "", ...o
});
const C = (o: Partial<RateRow> = {}): RateRow => R({ kind: "contract", itemCode: "", unit: "", rate: "", contractType: "Per metre", ratePerM: "85", estMetres: "2500", ...o });
const sheet = (rows: RateRow[]) => ({ company: "acme", rows });
const fx2300 = { fx: (c: string) => (c === "TZS" ? { rate: "2300", rateDate: "2020-01-01", source: "BOT" } : null) };

// decimals: the limit is enforced on what was typed (6 for rates and money, 2 for depths and estimates); the message says "up to 6"
for (const [text, dp, want] of [["85.123456", 6, "85.123456"], ["85.1234567", 6, null], ["85.1234560", 6, null], ["85.12345600", 6, null], ["0.0000001", 6, null], ["70.00", 6, "70"], ["70.000000", 6, "70"], ["1,234.5", 6, "1234.5"], ["50.00", 2, "50"], ["50.000", 2, null], ["0.125", 2, null]] as const) {
  assert.equal(parseDecimal(text, dp), want, `parseDecimal(${text}, ${dp})`);
}
for (const bad of ["85.1234567", "85.1234560"]) assert.match(buildRatePlan(sheet([R({ rate: bad })]), existing()).errors[0].message, /up to 6 decimals/, `rate ${bad} refused with the 6-decimal message`);
assert.equal(buildRatePlan(sheet([R({ rate: "85.123456" })]), existing()).errors.length, 0);
let p = buildRatePlan(sheet([R()]), existing());
assert.deepEqual(p.errors, []);
assert.deepEqual([p.toAddRates.length, p.toAddRates[0].itemCode, p.toAddRates[0].label, p.toAddRates[0].unit, p.toAddRates[0].unitRate, p.toAddRates[0].effectiveFrom, p.toAddRates[0].originalCurrency, p.toAddRates[0].fxRate], [1, "METER_DRILLED", "Drilled metres", "meter", "85", null, "USD", null], "blank effective_from stays NULL (= project start); label defaults from the built-in; USD has no FX");
p = buildRatePlan(sheet([R({ effectiveFrom: "2021-03-01", effectiveTo: "2021-12-31" })]), existing());
assert.deepEqual([p.toAddRates[0].effectiveFrom, p.toAddRates[0].effectiveTo], ["2021-03-01", "2021-12-31"]);
// unknown project: ERROR (the sheet is blocked, no project is created)
p = buildRatePlan(sheet([R({ project: "No Such Pit" })]), existing());
assert.equal(p.errors.length, 1); assert.match(p.errors[0].message, /never creates projects/); assert.equal(p.toAddRates.length, 0);
p = buildRatePlan(sheet([R({ project: "Twin Pit" }), R({ row: "r0002", project: "Twin Pit", client: "Cli B", itemCode: "WORK_TIME", unit: "hr", rate: "40" })]), existing());
assert.match(p.errors[0].message, /fill the client column/); assert.equal(p.toAddRates.length, 1, "client column disambiguates"); assert.equal(p.toAddRates[0].projectId, "p4");
// bad unit / currency / numbers / dates
for (const [o, re] of [
  [{ unit: "furlong" }, /unit is not one of/], [{ unit: "" }, /unit is not one of/], [{ currency: "XXX" }, /currency is not a known code/], [{ rate: "0" }, /rate must be a number above 0/], [{ rate: "-5" }, /rate must be/],
  [{ rate: "abc" }, /rate must be/], [{ rate: "99999999999" }, /rate must be/], [{ effectiveFrom: "2021-02-30" }, /effective_from must be a real date/], [{ effectiveFrom: "01/02/2021" }, /effective_from must be/],
  [{ effectiveFrom: "2021-05-01", effectiveTo: "2021-04-30" }, /before the start/], [{ effectiveTo: "2019-12-31" }, /before the start/], [{ itemCode: "" }, /item_code is empty/], [{ label: "a\u0007b" }, /control character/],
  [{ depthFrom: "10" }, /both be numbers/], [{ depthFrom: "10", depthTo: "5" }, /greater than depth_from/], [{ unit: "hr", itemCode: "WORK_TIME", depthFrom: "0", depthTo: "5" }, /meter lines only/],
  [{ contractType: "Per metre" }, /leave the contract columns empty/], [{ action: "maybe" }, /action must be/], [{ action: "review" }, /still 'review'/], [{ kind: "invoice" }, /kind must be/], [{ row: "x1" }, /row id must look like/], [{ project: "" }, /project is empty/]
] as Array<[Partial<RateRow>, RegExp]>) {
  const e = buildRatePlan(sheet([R(o)]), existing());
  assert.equal(e.errors.length, 1, JSON.stringify(o)); assert.match(e.errors[0].message, re, JSON.stringify(o)); assert.equal(e.toAddRates.length, 0);
}
assert.equal(buildRatePlan(sheet([R(), R()]), existing()).errors[0].message, "row id appears twice");
// skip / hold are not errors and not written
p = buildRatePlan(sheet([R({ action: "skip" }), R({ row: "r0002", action: "hold", project: "Nowhere" })]), existing());
assert.deepEqual([p.errors.length, p.skipped, p.held, p.toAddRates.length], [0, ["r0001"], ["r0002"], 0]);
// duplicates in the sheet
p = buildRatePlan(sheet([R(), R({ row: "r0002" })]), existing());
assert.deepEqual([p.errors.length, p.toAddRates.length, p.duplicates], [0, 1, ["r0002"]]);
p = buildRatePlan(sheet([R(), R({ row: "r0002", rate: "90" })]), existing());
assert.match(p.errors[0].message, /different line for this item code and start date/);
p = buildRatePlan(sheet([R(), R({ row: "r0002", effectiveFrom: "2022-01-01" })]), existing());
assert.deepEqual([p.errors.length, p.toAddRates.map((a) => [a.row, a.effectiveFrom])], [0, [["r0001", null], ["r0002", "2022-01-01"]]], "dated rate history: a second line for one code on a NEW start date is added");
p = buildRatePlan(sheet([R({ effectiveFrom: "2022-01-01" }), R({ row: "r0002", effectiveFrom: "2022-01-01", rate: "90" })]), existing());
assert.match(p.errors[0].message, /different line for this item code and start date/, "same code and start date with different values inside the sheet is still an error");
p = buildRatePlan(sheet([R(), R({ row: "r0002", effectiveFrom: "2020-01-01", rate: "90" })]), existing());
assert.match(p.errors[0].message, /different line for this item code and start date/, "a blank start and the explicit project start date are the SAME line");
// a known unit that is not the built-in unit is REVIEW, not written
p = buildRatePlan(sheet([R({ unit: "hr" })]), existing());
assert.deepEqual([p.errors.length, p.unitReview, p.toAddRates.length], [0, [{ row: "r0001", itemCode: "METER_DRILLED" }], 0]);
// the two hour items of the drilling report (setup/standby billing): known to project setup, so the importer accepts them in hours and sends a per-move unit to REVIEW
p = buildRatePlan(sheet([R({ itemCode: "SETUP_HOURS", unit: "hr", rate: "80" }), R({ row: "r0002", itemCode: "STANDBY_HOURS", unit: "hours", rate: "120" })]), existing());
assert.deepEqual([p.errors.length, p.unitReview.length, p.toAddRates.map((a) => [a.itemCode, a.unit, a.unitRate])], [0, 0, [["SETUP_HOURS", "hour", "80"], ["STANDBY_HOURS", "hour", "120"]]], "SETUP_HOURS and STANDBY_HOURS rows plan as hour lines with their built-in labels");
p = buildRatePlan(sheet([R({ itemCode: "SETUP_HOURS", unit: "move", rate: "80" })]), existing());
assert.deepEqual([p.unitReview, p.toAddRates.length], [[{ row: "r0001", itemCode: "SETUP_HOURS" }], 0], "a per-move unit on SETUP_HOURS is REVIEW, not written");
// F-SS2 (Scout): the older names are refused with a message that points at the new items, and nothing is planned
for (const [code, to] of [["STANDBY", "STANDBY_HOURS"], ["stand-by", "STANDBY_HOURS"], ["Standby", "STANDBY_HOURS"], ["STANDBY_HRS", "STANDBY_HOURS"], ["standby time", "STANDBY_HOURS"], ["PACK_MOVE_SET", "SETUP_HOURS"], ["pack/move/set", "SETUP_HOURS"], ["Pack Move Set Up", "SETUP_HOURS"], ["SET_UP_HOURS", "SETUP_HOURS"], ["setup", "SETUP_HOURS"], ["PACK_MOVE", "SETUP_HOURS"]] as const) {
  p = buildRatePlan(sheet([R({ itemCode: code, unit: "hr", rate: "30" })]), existing());
  assert.equal(p.errors.length, 1, `${code} is refused`);
  assert.match(p.errors[0].message, new RegExp(`retired name: use ${to}`), `${code} points at ${to}`);
  assert.deepEqual([p.toAddRates.length, p.exists.length, p.unitReview.length], [0, 0, 0], `${code}: nothing planned`);
}
p = buildRatePlan(sheet([R({ itemCode: "STANDBY_NIGHT", label: "Night standby", unit: "hr", rate: "30" }), R({ row: "r0002", itemCode: "SETUP_HOURS", unit: "hr", rate: "80" })]), existing());
assert.deepEqual([p.errors.length, p.toAddRates.map((a) => a.itemCode)], [0, ["STANDBY_NIGHT", "SETUP_HOURS"]], "only the retired names are refused: a different custom code and the canonical item still plan");
p = buildRatePlan(sheet([R({ itemCode: "custom charge", label: "Custom charge", unit: "each", rate: "12.5" })]), existing());
assert.deepEqual([p.toAddRates[0].itemCode, p.toAddRates[0].unit, p.toAddRates[0].sortOrder], ["CUSTOM_CHARGE", "each", 1000], "custom codes are allowed with any known unit");
p = buildRatePlan(sheet([R({ itemCode: "METER_DRILLED_0_50", label: "Stage 1", depthFrom: "0", depthTo: "50", stage: "Stage 1" })]), existing());
assert.deepEqual([p.toAddRates[0].depthFrom, p.toAddRates[0].depthTo, p.toAddRates[0].stage, p.toAddRates[0].unit], ["0", "50", "Stage 1", "meter"]);
// insert-only against stored lines
const stored = (o = {}) => ({ projectId: "p1", itemCode: "METER_DRILLED", unit: "meter", unitRate: "85", effectiveFrom: null, effectiveTo: null, originalAmount: null, originalCurrency: null, fxRate: null, ...o });
p = buildRatePlan(sheet([R()]), existing({ rates: [stored()] }));
assert.deepEqual([p.exists, p.differs, p.toAddRates.length], [["r0001"], [], 0], "same unit (synonym), rate, dates: already stored");
p = buildRatePlan(sheet([R({ rate: "90" })]), existing({ rates: [stored()] }));
assert.deepEqual([p.exists, p.differs, p.toAddRates.length], [[], [{ row: "r0001", what: "rate", itemCode: "METER_DRILLED" }], 0], "a different stored rate is never overwritten");
p = buildRatePlan(sheet([R({ effectiveFrom: "2021-01-01" })]), existing({ rates: [stored()] }));
assert.deepEqual([p.differs.length, p.toAddRates.map((a) => a.effectiveFrom)], [0, ["2021-01-01"]], "a NEW start date for a stored code inserts a history line (the stored line is untouched)");
p = buildRatePlan(sheet([R({ effectiveFrom: "2021-01-01", rate: "90" })]), existing({ rates: [stored(), stored({ effectiveFrom: "2021-01-01" })] }));
assert.deepEqual([p.differs, p.toAddRates.length, p.exists], [[{ row: "r0001", what: "rate", itemCode: "METER_DRILLED" }], 0, []], "the SAME start date with a different value stays REVIEW");
p = buildRatePlan(sheet([R({ effectiveFrom: "2021-01-01" })]), existing({ rates: [stored(), stored({ effectiveFrom: "2021-01-01" })] }));
assert.deepEqual([p.exists, p.differs.length, p.toAddRates.length], [["r0001"], 0, 0], "the same start date and the same value is a no-op");
p = buildRatePlan(sheet([R({ effectiveFrom: "2021-01-01", rate: "90" })]), existing({ rates: [stored()] }));
assert.deepEqual([p.differs.length, p.toAddRates.map((a) => [a.effectiveFrom, a.unitRate])], [0, [["2021-01-01", "90"]]], "a later line with a different rate is the point of history: inserted");
p = buildRatePlan(sheet([R({ effectiveFrom: "2020-01-01" })]), existing({ rates: [stored()] }));
assert.deepEqual([p.exists, p.toAddRates.length], [["r0001"], 0], "an explicit project-start date equals a stored blank start (same line, same value)");
p = buildRatePlan(sheet([R({ effectiveFrom: "2020-01-01", rate: "90" })]), existing({ rates: [stored()] }));
assert.deepEqual([p.differs.length, p.toAddRates.length], [1, 0], "an explicit project-start date with a different value than the stored blank start stays REVIEW (never two lines on one start day)");
p = buildRatePlan(sheet([R({ effectiveFrom: "2021-06-01", effectiveTo: "2021-06-30", rate: "99" })]), existing({ rates: [stored(), stored({ effectiveFrom: "2021-01-01", unitRate: "88" })] }));
assert.deepEqual([p.differs.length, p.toAddRates.length], [0, 1], "an exception window inside an earlier open line is a new start date: inserted (overlap is allowed; the latest start wins)");
// an INACTIVE stored line (a removed or archived code) is never the current line: not a no-op, never reactivated; a new start date still inserts
p = buildRatePlan(sheet([R()]), existing({ rates: [stored({ isActive: false })] }));
assert.deepEqual([p.exists, p.differs, p.toAddRates.length], [[], [{ row: "r0001", what: "inactive", itemCode: "METER_DRILLED" }], 0], "same value as an INACTIVE stored line on the same start: REVIEW, not 'already stored'");
p = buildRatePlan(sheet([R({ rate: "99" })]), existing({ rates: [stored({ isActive: false })] }));
assert.deepEqual([p.differs.map((d) => d.what), p.toAddRates.length], [["inactive"], 0], "a different value on an inactive line's start date: still REVIEW (inactive), never written");
p = buildRatePlan(sheet([R({ effectiveFrom: "2021-01-01", rate: "90" })]), existing({ rates: [stored({ isActive: false })] }));
assert.deepEqual([p.differs.map((d) => [d.row, d.what]), p.toAddRates.length], [[["r0001", "inactive"]], 0], "F-R1: a NEW start date for an archived (all-inactive) code is REVIEW: never an active line, never a reactivation");
p = buildRatePlan(sheet([R({ effectiveFrom: "2021-01-01", rate: "90" })]), existing({ rates: [stored({ isActive: false }), stored({ effectiveFrom: "2021-06-01", isActive: false })] }));
assert.deepEqual([p.differs.length, p.toAddRates.length], [1, 0], "F-R1: every line of the code inactive (several dates): REVIEW");
p = buildRatePlan(sheet([R({ effectiveFrom: "2021-01-01", rate: "90" })]), existing({ rates: [stored({ isActive: false }), stored({ effectiveFrom: "2021-06-01" })] }));
assert.deepEqual([p.differs.length, p.toAddRates.length], [0, 1], "a code with an ACTIVE line still takes a new dated line");
p = buildRatePlan(sheet([R({ effectiveFrom: "2021-01-01" })]), existing({ rates: [stored({ isActive: false }), stored({ effectiveFrom: "2021-01-01" })] }));
assert.deepEqual([p.exists, p.differs.length], [["r0001"], 0], "an active line on that start date is the current one: no-op");
p = buildRatePlan(sheet([R()]), existing({ rates: [stored({ isActive: true })] }));
assert.deepEqual(p.exists, ["r0001"], "isActive true behaves as before");
// F-R2: before the rate-history contract step (datedLines false) a SECOND line for a code is refused in the dry run: an ERROR row, never "to add", needsContractStep set, and the
// errors mean the CLI prints no sign-off code. A first line for a new code is fine; the same date (no-op / REVIEW) is unaffected.
const old = (o: Record<string, unknown>) => ({ ...existing(o), datedLines: false });
p = buildRatePlan(sheet([R({ effectiveFrom: "2021-01-01", rate: "90" })]), old({ rates: [stored({})] }));
assert.deepEqual([p.toAddRates.length, p.errors.map((e) => e.row), p.needsContractStep], [0, ["r0001"], true], "second dated line before the contract step: ERROR, nothing to add");
assert.match(p.errors[0].message, /rate-history contract step/);
p = buildRatePlan(sheet([R({ itemCode: "SURVEY", unit: "each", effectiveFrom: "2021-01-01", rate: "9" }), R({ row: "r0002", itemCode: "SURVEY", unit: "each", effectiveFrom: "2022-01-01", rate: "10" })]), old({ rates: [] }));
assert.deepEqual([p.toAddRates.map((a) => a.row), p.errors.map((e) => e.row), p.needsContractStep], [["r0001"], ["r0002"], true], "two new dates for one new code in the sheet: the first line is allowed, the second is refused");
p = buildRatePlan(sheet([R({})]), old({ rates: [stored({})] }));
assert.deepEqual([p.exists, p.errors.length, p.needsContractStep], [["r0001"], 0, false], "the same line on the old schema is still a no-op");
p = buildRatePlan(sheet([R({ rate: "99" })]), old({ rates: [stored({})] }));
assert.deepEqual([p.differs.length, p.errors.length, p.needsContractStep], [1, 0, false], "same date, different value on the old schema: still REVIEW");
p = buildRatePlan(sheet([R({ effectiveFrom: "2021-01-01", rate: "90" })]), existing({ rates: [stored({})] }));
assert.deepEqual([p.toAddRates.length, p.needsContractStep], [1, false], "after the contract step (datedLines absent) the same row is planned");

// other codes and other projects never collide with a code's history
p = buildRatePlan(sheet([R({ itemCode: "WORK_TIME", unit: "hr", rate: "40", effectiveFrom: "2021-01-01" })]), existing({ rates: [stored({ effectiveFrom: "2021-01-01" })] }));
assert.deepEqual([p.differs.length, p.toAddRates.length], [0, 1], "a stored date for METER_DRILLED does not collide with WORK_TIME");
p = buildRatePlan(sheet([R({ unit: "hr", itemCode: "WORK_TIME", rate: "40" })]), existing({ rates: [stored({ itemCode: "WORK_TIME", unit: "hour", unitRate: 40 })] }));
assert.deepEqual(p.exists, ["r0001"]);
// non-USD
p = buildRatePlan(sheet([R({ currency: "TZS", rate: "230000" })]), existing());
assert.deepEqual([p.errors.length, p.heldFx, p.toAddRates.length], [0, [{ row: "r0001", itemCode: "METER_DRILLED" }], 0], "no FX rate: withheld, nothing planned");
p = buildRatePlan(sheet([R({ currency: "tzs", rate: "230000" })]), existing(fx2300));
assert.deepEqual([p.heldFx.length, p.toAddRates[0].unitRate, p.toAddRates[0].originalAmount, p.toAddRates[0].originalCurrency, p.toAddRates[0].fxRate, p.toAddRates[0].fxRateDate, p.toAddRates[0].fxSource], [0, "100", "230000", "TZS", "2300", "2020-01-01", "BOT"]);
p = buildRatePlan(sheet([R({ currency: "EUR" })]), existing(fx2300));
assert.equal(p.heldFx.length, 1, "no rate for that currency: withheld");
p = buildRatePlan(sheet([R({ currency: "TZS", rate: "230000" })]), existing({ rates: [stored({ unitRate: 100, originalAmount: "230000", originalCurrency: "TZS", fxRate: "2300" })] }));
assert.deepEqual([p.exists, p.heldFx.length], [["r0001"], 0], "stored non-USD line with the same original amount: already stored, even with no FX source");
p = buildRatePlan(sheet([R({ currency: "TZS", rate: "230000" })]), { ...existing(fx2300), fx: () => ({ rate: "0", rateDate: "2020-01-01", source: "BOT" }) });
assert.equal(p.heldFx.length, 1, "a zero FX rate is not a rate");
// contract header
p = buildRatePlan(sheet([C()]), existing());
assert.deepEqual([p.errors.length, p.contractSets.length, p.contractSets[0].after], [0, 1, { type: "PER_METER", ratePerM: "85", dayRate: "0", lumpSum: "0", estMetres: "2500", estDays: "" }], "an unset contract is filled");
p = buildRatePlan(sheet([C({ project: "Set Pit", ratePerM: "50", estMetres: "1000" })]), existing());
assert.deepEqual([p.exists, p.contractSets.length], [["r0001"], 0], "equal to stored: nothing to do");
p = buildRatePlan(sheet([C({ project: "Set Pit", ratePerM: "60" })]), existing());
assert.deepEqual([p.differs, p.contractSets.length], [[{ row: "r0001", what: "contract" }], 0], "a set contract is never overwritten");
p = buildRatePlan(sheet([C({ contractType: "Day rate", ratePerM: "", dayRate: "1200", estMetres: "", estDays: "40" })]), existing());
assert.deepEqual([p.contractSets[0].after.type, p.contractSets[0].after.dayRate, p.contractSets[0].after.estDays], ["DAY_RATE", "1200", "40"]);
p = buildRatePlan(sheet([C({ contractType: "Lump sum", ratePerM: "", lumpSum: "50000", estMetres: "" })]), existing());
assert.equal(p.contractSets[0].after.type, "LUMP_SUM");
for (const [o, re] of [
  [{ contractType: "Weekly" }, /contract_type must be/], [{ ratePerM: "0" }, /required for this contract type/], [{ dayRate: "10" }, /only the rate for the contract type/], [{ ratePerM: "x" }, /not a valid amount/],
  [{ estMetres: "-4" }, /est_metres is not a valid number/], [{ itemCode: "METER_DRILLED" }, /leave the rate-line columns empty/], [{ effectiveFrom: "2021-01-01" }, /leave the rate-line columns empty/], [{ currency: "ZZZ" }, /currency is not a known code/]
] as Array<[Partial<RateRow>, RegExp]>) {
  const e = buildRatePlan(sheet([C(o)]), existing());
  assert.equal(e.errors.length, 1, JSON.stringify(o)); assert.match(e.errors[0].message, re); assert.equal(e.contractSets.length, 0);
}
p = buildRatePlan(sheet([C({ currency: "TZS", ratePerM: "195500" })]), existing());
assert.deepEqual([p.heldFx.length, p.contractSets.length], [1, 0], "non-USD contract with no FX rate: withheld");
p = buildRatePlan(sheet([C({ currency: "TZS", ratePerM: "195500" })]), existing(fx2300));
assert.equal(p.contractSets[0].after.ratePerM, "85", "converted at the project start date");
p = buildRatePlan(sheet([C(), C({ row: "r0002", ratePerM: "99" })]), existing());
assert.match(p.errors[0].message, /two different contract rows/);
p = buildRatePlan(sheet([C(), C({ row: "r0002" })]), existing());
assert.deepEqual([p.errors.length, p.duplicates, p.contractSets.length], [0, ["r0002"], 1]);
// F-M2: the same number written differently is not a conflict (stored vs sheet, and within the sheet)
p = buildRatePlan(sheet([R({ rate: "85.00" })]), existing({ rates: [stored()] }));
assert.deepEqual([p.exists, p.differs.length, p.toAddRates.length], [["r0001"], 0, 0], "stored 85 vs sheet 85.00");
p = buildRatePlan(sheet([R({ rate: "85.0" }), R({ row: "r0002", rate: "85" }), R({ row: "r0003", rate: "85.00" })]), existing());
assert.deepEqual([p.errors, p.toAddRates.length, p.duplicates], [[], 1, ["r0002", "r0003"]], "85.0 / 85 / 85.00 in one sheet: duplicates, not an error");
p = buildRatePlan(sheet([R({ rate: "70.00" }), R({ row: "r0002", rate: "70" })]), existing());
assert.deepEqual([p.errors.length, p.duplicates], [0, ["r0002"]]);
p = buildRatePlan(sheet([R({ rate: "70.00" }), R({ row: "r0002", rate: "70.01" })]), existing());
assert.match(p.errors[0].message, /different line for this item code and start date/, "a real difference is still a conflict");
p = buildRatePlan(sheet([R({ itemCode: "METER_DRILLED_0_50", depthFrom: "0", depthTo: "50.0" }), R({ row: "r0002", itemCode: "METER_DRILLED_0_50", depthFrom: "0.00", depthTo: "50" })]), existing());
assert.deepEqual([p.errors.length, p.duplicates, p.toAddRates[0].depthTo], [0, ["r0002"], "50"]);
p = buildRatePlan(sheet([R({ rate: "230000.00", currency: "TZS" })]), existing({ rates: [stored({ unitRate: 100, originalAmount: "230000", originalCurrency: "TZS", fxRate: "2300" })] }));
assert.deepEqual([p.exists, p.differs.length], [["r0001"], 0], "non-USD original amount 230000 vs 230000.00");
p = buildRatePlan(sheet([C({ project: "Set Pit", ratePerM: "50.00", estMetres: "1000.0" })]), existing());
assert.deepEqual([p.exists, p.differs.length, p.contractSets.length], [["r0001"], 0, 0], "stored contract 50 / 1000 vs sheet 50.00 / 1000.0");
p = buildRatePlan(sheet([C({ ratePerM: "85.0", estMetres: "2500" }), C({ row: "r0002", ratePerM: "85", estMetres: "2500.00" })]), existing());
assert.deepEqual([p.errors.length, p.duplicates, p.contractSets.length], [0, ["r0002"], 1], "two contract rows for one project that differ only in formatting");
p = buildRatePlan(sheet([C({ ratePerM: "85" }), C({ row: "r0002", ratePerM: "85.5" })]), existing());
assert.match(p.errors[0].message, /two different contract rows/, "a real difference is still an error");
assert.equal(ratesSignOff("a".repeat(64), buildRatePlan(sheet([R({ rate: "85.00" })]), existing())), ratesSignOff("a".repeat(64), buildRatePlan(sheet([R({ rate: "85" })]), existing())), "formatting does not change the sign-off code's plan");
// summary: counts only
assert.deepEqual(ratePlanSummary(buildRatePlan(sheet([R(), C({ row: "r0002" }), R({ row: "r0003", action: "skip" })]), existing())), { ratesToAdd: 1, contractsToSet: 1, alreadyStored: 0, duplicateRows: 0, differsFromStored: 0, withheldNoFx: 0, unitReview: 0, skipped: 1, held: 0, errors: 0, projects: 1 });
// sign-off binds sheet + plan
const base1 = buildRatePlan(sheet([R()]), existing());
const code = ratesSignOff("a".repeat(64), base1);
assert.match(code, /^[0-9a-f]{12}$/);
assert.equal(ratesSignOff("a".repeat(64), buildRatePlan(sheet([R()]), existing())), code, "deterministic");
assert.notEqual(ratesSignOff("b".repeat(64), base1), code, "another sheet");
assert.notEqual(ratesSignOff("a".repeat(64), buildRatePlan(sheet([R({ rate: "86" })]), existing())), code, "another value");
assert.notEqual(ratesSignOff("a".repeat(64), buildRatePlan(sheet([R({ currency: "TZS", rate: "230000" })]), existing(fx2300))), code);
assert.notEqual(ratesSignOff("a".repeat(64), buildRatePlan(sheet([R({ currency: "TZS", rate: "230000" })]), existing({ fx: () => ({ rate: "2400", rateDate: "2020-01-02", source: "BOT" }) }))), ratesSignOff("a".repeat(64), buildRatePlan(sheet([R({ currency: "TZS", rate: "230000" })]), existing(fx2300))), "a moved FX rate changes the code");

// ---- extract: a synthetic workbook; pay columns never read ----
const wb = readXlsxBuffer(buildXlsx([
  { name: "Rates", rows: [["Client:", "Cli A"], ["Job No", "Rate Pit"], [], ["Item code", "Description", "Unit", "Rate", "Currency", "Effective from", "Crew Pay"],
    ["METER_DRILLED", "Drilled meters", "m", 85, "USD", "2021-01-01", 987654], ["WORK_TIME", "Work time", "hrs", "40", undefined, undefined, 555111], ["=HYPERLINK(\"x\")", "Bad", "each", 3], ["Total", undefined, undefined, 125], ["STANDBY", undefined, undefined, undefined]] },
  { name: "Contract", rows: [["Client:", "Cli A"], ["Job No", "Rate Pit"], ["Contract type", "Per metre"], ["Rate per metre", 85], ["Estimated metres", 2500], ["Currency", "USD"]] },
  { name: "Crew Pay", rows: [["Item code", "Unit", "Rate"], ["PAY", "hr", 5]] },
  { name: "Notes", rows: [["just text"]] }
]));
const ex = extractRatesWorkbook("abcd1234", wb);
assert.deepEqual([ex.sheetsRead, ex.sheetsSkipped], [2, 2]);
assert.deepEqual(ex.candidates.map((c) => [c.kind, c.itemCode, c.unit, c.rate, c.currency, c.complete]), [
  ["rate", "METER_DRILLED", "m", "85", "USD", true], ["rate", "WORK_TIME", "hrs", "40", "", true], ["rate", "=HYPERLINK(\"x\")", "each", "3", "", true], ["rate", "STANDBY", "", "", "", false], ["contract", "", "", "", "USD", true]
]);
assert.deepEqual(ex.candidates[0].effectiveFrom, "2021-01-01");
assert.ok(!JSON.stringify(ex.candidates).match(/987654|555111/), "the Crew Pay column is never read");
assert.deepEqual(ex.candidates.at(-1)!.ratePerM + "|" + ex.candidates.at(-1)!.contractType + "|" + ex.candidates.at(-1)!.estMetres, "85|Per metre|2500");

// ---- review sheet: rows, defaults, CSV round trip, formula neutralisation, HTML ----
const rows = buildRateRows(ex.candidates, ex.titles, existing().projects);
assert.deepEqual(rows.map((r) => [r.row, r.kind, r.project, r.action, r.status]), [
  ["r0001", "rate", "Rate Pit", "add", "ready"], ["r0002", "rate", "Rate Pit", "add", "ready"], ["r0003", "rate", "Rate Pit", "add", "ready"], ["r0004", "rate", "Rate Pit", "review", "incomplete"], ["r0005", "contract", "Rate Pit", "add", "ready"]
]);
const noProj = buildRateRows(ex.candidates, new Map(), existing().projects);
assert.ok(noProj.every((r) => r.action === "review" && r.project === ""), "no project matched: every row is review");
const csv = renderRateCsv("acme", rows);
assert.match(csv, /^#rates-review-sheet,v1,acme\r?\n/);
assert.ok(csv.includes("'=HYPERLINK"), "formula-looking cells are neutralised on export");
const back = parseRateCsv(csv);
assert.deepEqual(back.rows, rows, "round trip restores every cell");
assert.equal(back.company, "acme");
assert.match(renderRateHtml("acme", rows, "2026-12-04T00:00:00Z"), /Insert-only/);
assert.ok(!renderRateHtml("acme", rows, "t").includes("<script"), "html is escaped");
for (const bad of ["", "#rates-review-sheet,v2,acme\nrow", "#rates-review-sheet,v1\nrow", "#rates-review-sheet,v1,acme\nrow,source\n", "#drilling-review-sheet,v1,acme\nrow"]) assert.throws(() => parseRateCsv(bad), RateReviewError, bad.slice(0, 30));
const long = renderRateCsv("acme", rows).trimEnd() + "\n" + "r0009,s,rate,P,,C,l,m,1,USD,,,,,,,,,,,,add,ready,n,EXTRA\n";
assert.throws(() => parseRateCsv(long), RateReviewError, "a row wider than the header");
const html = renderRateHtml("acme", [{ ...rows[0], project: "<img src=x onerror=1>" }], "t");
assert.ok(!html.includes("<img src=x") && html.includes("&lt;img"));

console.log("billing rates import lib passed: args; exact decimals and half-up FX conversion; unit and currency validation; unknown/ambiguous project; insert-only vs stored lines and contract; non-USD withheld without FX and converted with it; duplicates; sign-off binds sheet and plan; extract (no pay columns); review sheet round trip");
