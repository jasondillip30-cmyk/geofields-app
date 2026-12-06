// Wave 2, dec4 spec §2 billing feed, pure parts: the per-summary billable calculator (rate card in force on the date, units, contract fallback,
// day rate once per project-day) and the drilling plan's price-once rules. SYNTHETIC data only. No database (see test-mc-drilling-import-db).
import assert from "node:assert/strict";
import { Prisma } from "@prisma/client";

import { canonicalUnit, decToCents, lineCents, ratesInForce, summaryBillable, toCents, toDec, type ContractTerms, type RateLine } from "../src/lib/billing/summary-billable";
import { buildDrillPlan, drillPlanSummary, naturalKeyOf } from "./lib/drilling-import/plan";
import type { DrillRow, Existing, StoredSummary } from "./lib/drilling-import/types";

const NOW = new Date("2026-12-04T12:00:00Z");
const perM: ContractTerms = { contractType: "PER_METER", contractRatePerM: 85, contractDayRate: 0, projectStart: "2021-01-01" };
const dayR: ContractTerms = { contractType: "DAY_RATE", contractRatePerM: 0, contractDayRate: 4200, projectStart: "2021-01-01" };
const lump: ContractTerms = { contractType: "LUMP_SUM", contractRatePerM: 0, contractDayRate: 0, projectStart: "2021-01-01" };
const L = (o: Partial<RateLine>): RateLine => ({ itemCode: "METER_DRILLED", unit: "m", unitRate: 100, effectiveFrom: null, effectiveTo: null, ...o });
const S = (o: Partial<{ isoDate: string; metres: string | null; workHours: string | null; packMoves: string | null; standbyHours: string | null }> = {}) => ({ isoDate: "2021-03-01", metres: "10.00", workHours: "5.00", ...o });

// units and cents
assert.equal(canonicalUnit(" Metres "), "m");
assert.equal(canonicalUnit("HOURS"), "hr");
assert.equal(canonicalUnit("move"), "move");
assert.deepEqual([toCents(1.005), toCents(2.675), toCents(-3), toCents(Number.NaN), toCents(10)], ["1.01", "2.68", "0.00", "0.00", "10.00"], "half-up to cents; never negative");

// rate card in force on the date
const dated = [L({ unitRate: 90, effectiveTo: "2021-02-28" }), L({ unitRate: 110, effectiveFrom: "2021-03-01" })];
assert.equal(ratesInForce(dated, "2021-02-28", "2021-01-01")[0].unitRate, 90);
assert.equal(ratesInForce(dated, "2021-03-01", "2021-01-01")[0].unitRate, 110);
assert.deepEqual(ratesInForce([L({ effectiveFrom: "2021-06-01" })], "2021-03-01", "2021-01-01"), [], "not yet in force");
assert.deepEqual(ratesInForce([L({ effectiveTo: "2021-01-31" })], "2021-03-01", "2021-01-01"), [], "expired");
assert.deepEqual(ratesInForce([L({})], "2020-12-31", "2021-01-01"), [], "NULL effectiveFrom = from the project start");

// LINES: metres x METER_DRILLED + hours x WORK_TIME
assert.deepEqual(summaryBillable(S(), perM, [L({}), L({ itemCode: "work time", unit: "hours", unitRate: 40 })]), { amount: "1200.00", basis: "LINES", unmatched: [], unitMismatch: [] });
assert.deepEqual(summaryBillable(S({ isoDate: "2021-02-01" }), perM, dated), { amount: "900.00", basis: "LINES", unmatched: ["WORK_TIME"], unitMismatch: [] }, "the rate in force on the summary date; no WORK_TIME line = not billed by the hour");
assert.deepEqual(summaryBillable(S(), perM, [L({ unit: "ft" })]), { amount: "0.00", basis: "LINES", unmatched: ["WORK_TIME"], unitMismatch: ["METER_DRILLED"] }, "a unit mismatch adds 0 and is listed, never converted");
assert.equal(summaryBillable(S({ metres: "12.345" }), perM, [L({ unitRate: 33.33 })]).amount, "411.46");

// contract fallback
assert.deepEqual(summaryBillable(S(), perM, []), { amount: "850.00", basis: "PER_METER", unmatched: ["METER_DRILLED", "WORK_TIME"], unitMismatch: [] });
assert.equal(summaryBillable(S(), perM, [L({ effectiveFrom: "2022-01-01" })]).basis, "PER_METER", "no rate in force: contract rate");
assert.equal(summaryBillable(S({ metres: null }), perM, []).basis, "NONE");
assert.equal(summaryBillable(S(), { ...perM, contractRatePerM: 0 }, []).basis, "NONE");
assert.deepEqual(summaryBillable(S(), dayR, []).amount, "4200.00");
assert.deepEqual([summaryBillable(S(), dayR, [], true).amount, summaryBillable(S(), dayR, [], true).basis], ["0.00", "DAY_RATE"], "second row of the same project-day");
assert.equal(summaryBillable(S(), { ...dayR, contractDayRate: 0 }, []).basis, "NONE");
assert.deepEqual([summaryBillable(S(), lump, []).amount, summaryBillable(S(), lump, []).basis], ["0.00", "LUMP_SUM"], "a lump sum stays on the project");

// ---- drilling plan: price once ----
const R = (o: Partial<DrillRow>): DrillRow => ({ row: "d0001", source: "f:s#r6", date: "2021-03-01", project: "Pit One", client: "", rig: "", hole: "DH-1", plod: "", fromM: "0", toM: "10", metres: "10", hours: "5", packMove: "", area: "", action: "add", status: "ready", notes: "", ...o });
const st = (o: Partial<StoredSummary>): StoredSummary => {
  const x = { id: "s1", projectId: "p1", isoDate: "2021-03-01", holeNumber: "DH-1", plodRef: null, areaLocation: null, rigId: null, fromMeter: "0.00", toMeter: "10.00", metres: "10.00", workHours: "5.00", packMoveSet: null, naturalKey: "", billableAmount: "0.00", billableBasis: null, ...o };
  x.naturalKey = naturalKeyOf([x.isoDate, x.holeNumber, x.plodRef, x.fromMeter, x.toMeter, x.metres, x.workHours, x.packMoveSet, x.areaLocation]);
  return x;
};
const ex = (stored: StoredSummary[], contract: ContractTerms = perM, rates: RateLine[] = []): Existing => ({
  projects: [{ id: "p1", name: "Pit One", clientId: "c1", clientName: "Acme Test Co" }], rigs: [{ id: "r1", rigCode: "RIG-1" }],
  keys: new Set(stored.map((x) => `${x.projectId}\u0000${x.naturalKey}`)), stored,
  billing: { contracts: new Map([["p1", contract]]), rates: new Map([["p1", rates]]) }
});
const sheet = (rows: DrillRow[]) => ({ company: "geo", rows });

// new rows are priced
let dp = buildDrillPlan(sheet([R({}), R({ row: "d0002", hole: "DH-2" })]), ex([]), NOW);
assert.deepEqual(dp.toAdd.map((a) => [a.billableAmount, a.billableBasis]), [["850.00", "PER_METER"], ["850.00", "PER_METER"]]);
assert.deepEqual(drillPlanSummary(dp).pricedByBasis, { PER_METER: 2 }, "counts by basis only (no amounts) for stdout");
// day rate once per project-day, also against a stored row that already took it
dp = buildDrillPlan(sheet([R({}), R({ row: "d0002", hole: "DH-2" }), R({ row: "d0003", date: "2021-03-02" })]), ex([], dayR), NOW);
assert.deepEqual(dp.toAdd.map((a) => a.billableAmount), ["4200.00", "0.00", "4200.00"]);
dp = buildDrillPlan(sheet([R({ hole: "DH-9" })]), ex([st({ id: "s7", holeNumber: "DH-7", billableAmount: "4200.00", billableBasis: "DAY_RATE" })], dayR), NOW);
assert.deepEqual([dp.toAdd[0].billableAmount, dp.toAdd[0].billableBasis], ["0.00", "DAY_RATE"]);
// unchanged and already priced: untouched even after a rate-card change
dp = buildDrillPlan(sheet([R({})]), ex([st({ billableAmount: "850.00", billableBasis: "PER_METER" })], perM, [L({ unitRate: 999 })]), NOW);
assert.deepEqual([dp.exists, dp.corrections.length], [["d0001"], 0], "a priced row is never re-priced by a rate-card edit");
// unchanged but never priced: a pricing-only correction (needs sign-off)
dp = buildDrillPlan(sheet([R({})]), ex([st({})]), NOW);
assert.deepEqual(dp.corrections, [{ row: "d0001", table: "DrillingSummary", id: "s1", changes: [{ field: "billable_amount", old: "0.00", new: "850.00" }, { field: "billable_basis", old: null, new: "PER_METER" }] }]);
assert.deepEqual([dp.exists, dp.replacements.get("s1")!.metres, dp.replacements.get("s1")!.billableAmount], [[], "10.00", "850.00"]);
dp = buildDrillPlan(sheet([R({})]), ex([st({})], lump), NOW);
assert.deepEqual([dp.corrections[0].changes.map((c) => c.field), dp.replacements.get("s1")!.billableAmount], [["billable_basis"], "0.00"], "lump sum: the basis is recorded, amount 0");
dp = buildDrillPlan(sheet([R({})]), ex([st({})], { ...perM, contractRatePerM: 0 }), NOW);
assert.deepEqual([dp.exists, dp.corrections.length], [["d0001"], 0], "nothing billable: stays unpriced, no correction noise");
// a measured correction re-prices; a text-only correction keeps the stored amount
dp = buildDrillPlan(sheet([R({ toM: "12", metres: "12" })]), ex([st({ billableAmount: "850.00", billableBasis: "PER_METER" })]), NOW);
assert.deepEqual(dp.corrections[0].changes.slice(-1), [{ field: "billable_amount", old: "850.00", new: "1020.00" }]);
dp = buildDrillPlan(sheet([R({ area: "North" })]), ex([st({ billableAmount: "850.00", billableBasis: "PER_METER" })], perM, [L({ unitRate: 999 })]), NOW);
assert.deepEqual([dp.corrections[0].changes.map((c) => c.field), dp.replacements.get("s1")!.billableAmount], [["area"], "850.00"]);
// no billing terms loaded (older callers): nothing priced
dp = buildDrillPlan(sheet([R({})]), { ...ex([]), billing: undefined }, NOW);
assert.deepEqual([dp.toAdd[0].billableBasis, dp.billing], [undefined, null]);

// ---- Sentinel SF: a held (non-USD, no booked FX) rate never falls back to USD pricing ----
assert.deepEqual(summaryBillable(S(), perM, [L({ held: true })]), { amount: "0.00", basis: "NONE", unmatched: ["WORK_TIME"], unitMismatch: [], held: ["METER_DRILLED"] }, "held line: unpriced, not the contract rate");
assert.equal(summaryBillable(S(), perM, [L({ held: true }), L({ itemCode: "WORK_TIME", unit: "hr", unitRate: 40 })]).basis, "NONE", "and the other lines are not billed alone");
assert.equal(summaryBillable(S(), dayR, [L({ held: true })]).basis, "NONE", "no day-rate fallback either");
assert.equal(summaryBillable(S({ metres: null }), perM, [L({ held: true })]).basis, "NONE", "held line with no quantity: still no fallback (metres null -> NONE anyway)");
assert.equal(summaryBillable(S({ workHours: "0" }), perM, [L({ held: true, effectiveTo: "2021-01-31" })]).basis, "PER_METER", "a held line not in force on the date does not block");
dp = buildDrillPlan(sheet([R({})]), ex([], perM, [L({ held: true })]), NOW);
assert.deepEqual([dp.toAdd[0].billableAmount, dp.toAdd[0].billableBasis, dp.billing!.heldFx], ["0.00", "NONE", [{ row: "d0001", itemCode: "METER_DRILLED" }]]);

// ---- Scout F1: exact money, ROUND_HALF_UP ----
assert.equal(lineCents("5.00", 1930.215), "9651.08", "5.00 m @ 1930.215 (float math gives 9651.07)");
assert.equal(summaryBillable(S({ metres: "5.00", workHours: null }), perM, [L({ unitRate: 1930.215 })]).amount, "9651.08");
assert.equal(summaryBillable(S({ metres: "5.00", workHours: null }), { ...perM, contractRatePerM: 1930.215 }, []).amount, "9651.08", "contract fallback too");
assert.deepEqual([decToCents(toDec("0.005")), decToCents(toDec("0.00499999")), decToCents(toDec("1e2")), decToCents(toDec(1e-7)), decToCents(toDec("-3"))], ["0.01", "0.00", "100.00", "0.00", "0.00"]);
assert.throws(() => toDec("12abc"), /Not a decimal/);
// deterministic fuzz against Prisma.Decimal (decimal.js) as the reference
let seed = 0x5eed1234;
const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
const D = Prisma.Decimal;
for (let i = 0; i < 5000; i += 1) {
  const metres = (Math.floor(rnd() * 100000) / 100).toFixed(2);
  const hours = (Math.floor(rnd() * 2400) / 100).toFixed(2);
  const rateM = Math.round(rnd() * 5_000_000) / 1000 + (rnd() < 0.3 ? 0.0005 : 0); // up to 4 decimals, many exact .xx5 ties
  const rateH = Math.round(rnd() * 50_000) / 100;
  const ref = new D(metres).mul(new D(String(rateM))).add(new D(hours).mul(new D(String(rateH)))).toDecimalPlaces(2, D.ROUND_HALF_UP);
  const got = summaryBillable(S({ metres, workHours: hours }), perM, [L({ unitRate: rateM }), L({ itemCode: "WORK_TIME", unit: "hr", unitRate: rateH })]).amount;
  assert.equal(got, ref.gt(0) ? ref.toFixed(2) : "0.00", `fuzz ${i}: ${metres} m @ ${rateM} + ${hours} h @ ${rateH}`);
  const one = new D(metres).mul(new D(String(rateM))).toDecimalPlaces(2, D.ROUND_HALF_UP);
  assert.equal(lineCents(metres, rateM), one.gt(0) ? one.toFixed(2) : "0.00");
}

// ---- Wave 2 lines: RIG_MOVE from the pack-move-set value; STANDBY has no source field ----
const MV = (o: Partial<RateLine> = {}) => L({ itemCode: "RIG_MOVE", unit: "move", unitRate: 1500, ...o });
const SB = (o: Partial<RateLine> = {}) => L({ itemCode: "STANDBY", unit: "hr", unitRate: 120, ...o });
assert.deepEqual(summaryBillable(S({ packMoves: "2.00" }), perM, [L({}), MV()]), { amount: "4000.00", basis: "LINES", unmatched: ["WORK_TIME"], unitMismatch: [] }, "10 m x 100 + 2 moves x 1500");
assert.deepEqual(summaryBillable(S({ metres: null, workHours: null, packMoves: "1" }), perM, [MV()]), { amount: "1500.00", basis: "LINES", unmatched: [], unitMismatch: [] }, "a move-only day bills the move");
assert.equal(summaryBillable(S({ metres: null, workHours: null, packMoves: "1" }), perM, [MV({ unit: "moves" })]).amount, "1500.00", "unit synonym: moves");
assert.equal(summaryBillable(S({ packMoves: "0.00" }), perM, [MV()]).basis, "PER_METER", "no move that day: nothing to bill, contract fallback as before");
assert.equal(summaryBillable(S({ packMoves: "2" }), perM, [L({})]).amount, "1000.00", "no hours or move rate in force: the pack-move-set value is not billed, listed for review (missingRate)");
assert.deepEqual([summaryBillable(S({ packMoves: "2" }), perM, [L({}), MV({ effectiveTo: "2021-02-28" })]).unmatched, summaryBillable(S({ packMoves: "2" }), perM, [L({}), MV({ effectiveTo: "2021-02-28" })]).missingRate], [["WORK_TIME"], ["SETUP_HOURS"]], "RIG_MOVE rate expired on the summary date: the hours have no rate, REVIEW");
assert.deepEqual(summaryBillable(S({ packMoves: "2" }), perM, [L({}), MV({ unit: "hr" })]), { amount: "1000.00", basis: "LINES", unmatched: ["WORK_TIME"], unitMismatch: ["RIG_MOVE"] }, "unit mismatch: REVIEW, adds 0");
assert.deepEqual(summaryBillable(S({ packMoves: "1.50" }), perM, [L({}), MV()]), { amount: "1000.00", basis: "LINES", unmatched: ["WORK_TIME"], unitMismatch: [], notWhole: ["RIG_MOVE"] }, "a fractional pack-move value is not a move count: REVIEW, adds 0");
assert.equal(summaryBillable(S({ packMoves: "1.50" }), perM, [L({})]).notWhole, undefined, "no RIG_MOVE rate in force: no review noise");
assert.deepEqual(summaryBillable(S({ packMoves: "2" }), perM, [L({}), MV({ held: true })]).held, ["RIG_MOVE"], "held FX applies to moves too");
assert.equal(summaryBillable(S({ packMoves: "2" }), perM, [L({}), MV({ held: true })]).basis, "NONE");
assert.deepEqual(summaryBillable(S(), perM, [L({}), SB()]), { amount: "1000.00", basis: "LINES", unmatched: ["WORK_TIME"], unitMismatch: [], missingSource: ["STANDBY"] }, "STANDBY in force but no standby field: REVIEW, adds 0");
assert.deepEqual(summaryBillable(S(), perM, [SB()]).missingSource, ["STANDBY"], "also on the contract fallback path");
assert.equal(summaryBillable(S(), perM, [SB({ effectiveTo: "2021-02-28" })]).missingSource, undefined, "STANDBY rate not in force: no review");
assert.equal(summaryBillable(S({ packMoves: "3" }), perM, [L({}), SB(), MV()]).amount, "5500.00", "STANDBY never adds an amount");
// ---- Jason (5 Dec): pack / move / set is HOURS. SETUP_HOURS x hours and STANDBY_HOURS x hours are the default; a per-move rate is kept only where a project already has one ----
const SU = (o: Partial<RateLine> = {}) => L({ itemCode: "SETUP_HOURS", unit: "hr", unitRate: 80, ...o });
const SBH = (o: Partial<RateLine> = {}) => L({ itemCode: "STANDBY_HOURS", unit: "hour", unitRate: 120, ...o });
assert.deepEqual(summaryBillable(S({ metres: null, workHours: null, packMoves: "2.50" }), perM, [SU()]), { amount: "200.00", basis: "LINES", unmatched: [], unitMismatch: [] }, "2.5 h x 80: a fraction is hours, not a REVIEW");
assert.equal(summaryBillable(S({ packMoves: "1.50" }), perM, [L({}), SU()]).amount, "1120.00", "10 m x 100 + 1.5 h x 80");
assert.equal(summaryBillable(S({ metres: null, workHours: null, packMoves: "2" }), perM, [L({ itemCode: "PACK_MOVE_SET", unit: "hr", unitRate: 90 })]).amount, "180.00", "an older PACK_MOVE_SET hour line prices too");
assert.equal(summaryBillable(S({ packMoves: "2" }), perM, [L({}), SU(), MV()]).amount, "1160.00", "hours win: with a SETUP_HOURS rate the per-move rate is NOT also billed (no double billing)");
assert.equal(summaryBillable(S({ packMoves: "2" }), perM, [L({}), SU(), MV()]).notWhole, undefined);
assert.deepEqual(summaryBillable(S({ metres: null, workHours: null, packMoves: "2" }), perM, [MV()]).amount, "3000.00", "a project that only has a per-move rate keeps billing moves (no data loss)");
let sb = summaryBillable(S({ metres: null, workHours: null, packMoves: "2" }), perM, []);
assert.deepEqual([sb.amount, sb.missingRate], ["0.00", ["SETUP_HOURS"]], "set-up hours and no rate at all: REVIEW naming the code, never a silent 0");
sb = summaryBillable(S({ packMoves: "2" }), perM, [L({}), SU({ effectiveTo: "2021-02-28" })]);
assert.deepEqual([sb.amount, sb.missingRate], ["1000.00", ["SETUP_HOURS"]], "rate expired on the summary date: REVIEW, never another date's rate");
assert.deepEqual(summaryBillable(S({ packMoves: "2" }), perM, [L({}), SU({ unit: "move" })]).unitMismatch, ["SETUP_HOURS"], "a per-move unit on the hours code is a unit-mismatch REVIEW");
assert.equal(summaryBillable(S({ packMoves: "2" }), perM, [L({}), SU({ held: true })]).basis, "NONE", "held FX applies to set-up hours too");
assert.equal(summaryBillable(S({ packMoves: "0" }), perM, [L({}), SU()]).missingRate, undefined, "no hours, no review");
sb = summaryBillable(S({ metres: null, workHours: null, standbyHours: "3.5" }), perM, [SBH()]);
assert.deepEqual([sb.amount, sb.missingSource], ["420.00", undefined], "STANDBY_HOURS x standby hours when the caller has them");
assert.equal(summaryBillable(S({ metres: null, workHours: null, standbyHours: "2" }), perM, [L({ itemCode: "STANDBY", unit: "hr", unitRate: 100 })]).amount, "200.00", "an older STANDBY hour line prices too");
sb = summaryBillable(S({ metres: null, workHours: null, standbyHours: "2" }), perM, []);
assert.deepEqual([sb.amount, sb.missingRate], ["0.00", ["STANDBY_HOURS"]], "standby hours and no rate: REVIEW");
assert.deepEqual(summaryBillable(S(), perM, [L({}), SBH()]).missingSource, ["STANDBY_HOURS"], "a standby rate but no standby hours supplied (the import has no such column): REVIEW, adds 0");
assert.equal(summaryBillable(S({ packMoves: "2", standbyHours: "1" }), perM, [L({}), SU(), SBH()]).amount, "1280.00", "10 m x 100 + 2 h x 80 + 1 h x 120");
dp = buildDrillPlan(sheet([R({ packMove: "2.5" })]), ex([], perM, [L({}), SU()]), NOW);
assert.deepEqual([dp.toAdd.map((a) => [a.billableAmount, a.billableBasis]), dp.billing!.notWhole.length, dp.billing!.missingRate.length], [[["1200.00", "LINES"]], 0, 0], "the import prices the pack-move-set column as hours");
dp = buildDrillPlan(sheet([R({ packMove: "2.5" })]), ex([], perM, [L({})]), NOW);
assert.deepEqual([dp.billing!.missingRate, drillPlanSummary(dp).missingRateLines], [[{ row: "d0001", itemCode: "SETUP_HOURS" }], 1], "no hours rate: listed for review (row + code only)");
for (let i = 0; i < 1000; i += 1) {
  const moves = String(Math.floor(rnd() * 40));
  const rateV = Math.round(rnd() * 3_000_000) / 1000 + (rnd() < 0.3 ? 0.0005 : 0);
  const ref = new D(moves).mul(new D(String(rateV))).toDecimalPlaces(2, D.ROUND_HALF_UP);
  const got = summaryBillable(S({ metres: null, workHours: null, packMoves: moves }), perM, [MV({ unitRate: rateV })]).amount;
  assert.equal(got, ref.gt(0) ? ref.toFixed(2) : "0.00", `move fuzz ${i}: ${moves} x ${rateV}`);
}
// import plan: moves are priced at import, listed (row + code only) for review, never re-priced by a rate-card edit
const withMv = [L({}), MV(), SB()];
dp = buildDrillPlan(sheet([R({ packMove: "2" }), R({ row: "d0002", hole: "DH-2", packMove: "1.5" })]), ex([], perM, withMv), NOW);
assert.deepEqual(dp.toAdd.map((a) => [a.billableAmount, a.billableBasis]), [["4000.00", "LINES"], ["1000.00", "LINES"]]);
assert.deepEqual([dp.billing!.notWhole, dp.billing!.missingSource.length], [[{ row: "d0002", itemCode: "RIG_MOVE" }], 2]);
assert.deepEqual([drillPlanSummary(dp).notWholeMoveLines, drillPlanSummary(dp).missingSourceLines], [1, 2]);
dp = buildDrillPlan(sheet([R({ packMove: "2" })]), ex([st({ packMoveSet: "2.00", billableAmount: "4000.00", billableBasis: "LINES" })], perM, [L({}), MV({ unitRate: 9999 })]), NOW);
assert.deepEqual([dp.exists, dp.corrections.length], [["d0001"], 0], "a priced move row is never re-priced by a rate-card edit");
dp = buildDrillPlan(sheet([R({ packMove: "3" })]), ex([st({ packMoveSet: "2.00", billableAmount: "4000.00", billableBasis: "LINES" })], perM, withMv), NOW);
assert.deepEqual(dp.corrections[0].changes.slice(-1), [{ field: "billable_amount", old: "4000.00", new: "5500.00" }], "a corrected move count re-prices");

console.log("billing feed lib: ok");
