// Wave 2 live pricing (dec4 §2), pure part: priceReportBillable (the rate in force on the report date, exact half-up money, unpriced results, held lines,
// legacy contract fallback) and that the live routes use it. SYNTHETIC data only. No database (routes: test-mc-live-pricing-db).
import assert from "node:assert/strict";
import fs from "node:fs";

import { hasStoredBillableAmount, priceReportBillable, reportBillableAmount, shouldRecomputeLegacyAmount, type ReportRateRow } from "../src/lib/billing/report-billable";
import { calculateProjectRevenueFromBillableLines } from "../src/lib/project-revenue-calculator";

const rate = (o: Partial<ReportRateRow> = {}): ReportRateRow => ({ itemCode: "METER_DRILLED", unit: "meter", unitRate: 100, effectiveFrom: null, effectiveTo: null, originalCurrency: null, fxRate: null, ...o });
const price = (o: Partial<Parameters<typeof priceReportBillable>[0]> = {}) => priceReportBillable({
  reportDate: "2026-03-15", projectStart: "2020-01-01", lines: [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 10 }], rates: [rate()], metres: 10, contractRatePerM: 7, ...o
});

// rate on the date; NULL from = project start
assert.deepEqual(price(), { amount: "1000.00", basis: "LINES", noRate: [], unitMismatch: [], held: [] });
assert.equal(price({ reportDate: "2020-01-01" }).amount, "1000.00", "NULL from: in force from the project start day");
const beforeStart = price({ reportDate: "2019-12-31" });
assert.deepEqual(beforeStart, { amount: "0.00", basis: "NONE", noRate: [], unitMismatch: [], held: [], beforeProjectStart: true }, "before the project start: unpriced and flagged, not a silent 0");
assert.deepEqual(price({ reportDate: "2019-12-31", lines: [], metres: 10, contractRatePerM: 7.77 }), { amount: "0.00", basis: "NONE", noRate: [], unitMismatch: [], held: [], beforeProjectStart: true }, "before the project start: no contract fallback either");
assert.equal(price({ reportDate: "2020-01-01", lines: [], metres: 10, contractRatePerM: 7.77 }).amount, "77.70", "on the start day the contract fallback still applies when there are no lines");
// dated lines and boundaries (from and to are inclusive)
const dated = [rate({ unitRate: 100, effectiveFrom: "2026-03-01", effectiveTo: "2026-03-31" }), rate({ unitRate: 120, effectiveFrom: "2026-04-01" })];
for (const [d, want] of [["2026-02-28", "0.00"], ["2026-03-01", "1000.00"], ["2026-03-31", "1000.00"], ["2026-04-01", "1200.00"], ["2027-01-01", "1200.00"]] as const) {
  assert.equal(price({ reportDate: d, rates: dated }).amount, want, `rate in force on ${d}`);
}
assert.equal(price({ reportDate: new Date("2026-03-31T00:00:00Z"), rates: dated }).amount, "1000.00", "a Date works like its ISO day");
assert.equal(price({ reportDate: "2026-03-15", rates: [rate({ effectiveFrom: new Date("2026-03-15T00:00:00Z") })] }).amount, "1000.00", "Date columns from Prisma");
// no rate: unpriced, never the contract fallback, never another date's rate
assert.deepEqual(price({ rates: [] }), { amount: "0.00", basis: "LINES", noRate: ["METER_DRILLED"], unitMismatch: [], held: [] });
assert.equal(price({ rates: [rate({ itemCode: "WORK_TIME", unit: "hour" })] }).amount, "0.00");
assert.equal(price({ reportDate: "2026-02-28", rates: dated }).amount, "0.00", "a later rate never prices an earlier report");
// unit mismatch: 0 and listed; synonyms match
assert.deepEqual(price({ lines: [{ itemCode: "METER_DRILLED", unit: "hour", quantity: 10 }] }), { amount: "0.00", basis: "LINES", noRate: [], unitMismatch: ["METER_DRILLED"], held: [] });
assert.equal(price({ rates: [rate({ unit: "m" })] }).amount, "1000.00", "meter = m");
assert.equal(price({ lines: [{ itemCode: "WORK_TIME", unit: "hr", quantity: 5 }], rates: [rate({ itemCode: "WORK_TIME", unit: "hour", unitRate: 40.75 })] }).amount, "203.75", "hour = hr");
// mixed lines: priced lines add, unpriced ones are listed
const mixed = price({ lines: [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 10 }, { itemCode: "STANDBY", unit: "hour", quantity: 2 }, { itemCode: "WORK_TIME", unit: "min", quantity: 3 }], rates: [rate(), rate({ itemCode: "WORK_TIME", unit: "hour", unitRate: 40 })] });
assert.deepEqual([mixed.amount, mixed.noRate, mixed.unitMismatch], ["1000.00", ["STANDBY"], ["WORK_TIME"]]);
// held (non-USD, no booked FX rate): the whole report is unpriced, never USD, never contract, other lines not billed alone
const held = price({ lines: [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 10 }, { itemCode: "WORK_TIME", unit: "hour", quantity: 5 }], rates: [rate({ unitRate: 100, originalCurrency: "TZS", fxRate: null }), rate({ itemCode: "WORK_TIME", unit: "hour", unitRate: 40 })] });
assert.deepEqual([held.amount, held.basis, held.held], ["0.00", "NONE", ["METER_DRILLED"]]);
assert.equal(price({ rates: [rate({ originalCurrency: "TZS", fxRate: "2300" })] }).amount, "1000.00", "a booked FX rate: the stored USD unitRate prices it");
assert.equal(price({ rates: [rate({ originalCurrency: "USD", fxRate: null })] }).amount, "1000.00", "USD is never held");
assert.equal(price({ reportDate: "2026-05-01", rates: [rate({ originalCurrency: "TZS", fxRate: null, effectiveTo: "2026-03-31" })] }).held.length, 0, "a held line that is not in force does not block");
// exact half-up money (no float product)
assert.equal(price({ lines: [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 5 }], rates: [rate({ unitRate: 1930.215 })] }).amount, "9651.08");
assert.equal(price({ lines: [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 0.1 }, { itemCode: "WORK_TIME", unit: "hour", quantity: 0.2 }], rates: [rate({ unitRate: 0.3 }), rate({ itemCode: "WORK_TIME", unit: "hour", unitRate: 0.3 })] }).amount, "0.09", "0.03 + 0.06 exactly");
assert.equal(price({ lines: [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 1 }], rates: [rate({ unitRate: 0.005 })] }).amount, "0.01", "half up");
// bad lines are skipped like before
assert.equal(price({ lines: [{ itemCode: "METER_DRILLED", unit: "meter", quantity: -3 }, { itemCode: "", unit: "meter", quantity: 4 }, { itemCode: "METER_DRILLED", unit: "meter", quantity: Number.NaN }] }).amount, "0.00");
assert.equal(price({ rates: [rate({ unitRate: -1 })] }).noRate.length, 1, "a negative stored rate is not a rate");
// legacy contract fallback: ONLY when the report has no billable lines (the old behaviour): metres x contractRatePerM
assert.deepEqual(price({ lines: [], metres: 10, contractRatePerM: 7.77 }), { amount: "77.70", basis: "CONTRACT", noRate: [], unitMismatch: [], held: [] });
assert.equal(price({ lines: null, metres: 1.005, contractRatePerM: 100 }).amount, "100.50");
assert.deepEqual([price({ lines: [], metres: -1 }).amount, price({ lines: [], contractRatePerM: -1 }).amount, price({ lines: [], metres: 0 }).basis], ["0.00", "0.00", "NONE"]);
assert.equal(price({ lines: [], rates: [rate({ originalCurrency: "TZS", fxRate: null })] }).amount, "70.00", "with no lines the rate card is not consulted (old behaviour)");

// the live routes price through this helper, not the old float calculator
const post = fs.readFileSync("src/app/api/drilling-reports/route.ts", "utf8");
const patch = fs.readFileSync("src/app/api/drilling-reports/[reportId]/route.ts", "utf8");
for (const [name, src] of [["POST/GET list", post], ["PATCH", patch]] as const) {
  assert.match(src, /priceReportBillable\(|priceReportWithOperationalHours\(/, `${name} prices with the rate in force (priceReportWithOperationalHours wraps priceReportBillable)`);
  assert.doesNotMatch(src, /calculateDrillReportBillableAmount/, `${name} no longer uses the undated calculator`);
  assert.match(src, /reportRateSelect/, `${name} reads the effective dates`);
}
assert.match(post, /reportBillableAmount/, "the list uses the shared stored-amount helper");
assert.doesNotMatch(post, /!hasStoredBillableAmount/, "the old never-NULL recompute test is gone from the list");
assert.match(post, /isBeforeProjectStart/, "the list flags a report dated before the project start");
assert.match(patch, /existing\.billableLines/, "a PATCH that omits billableLines keeps the stored lines");
assert.match(fs.readFileSync("src/app/api/spending/summary/route.ts", "utf8"), /projectStart: projectRateCard\.startDate/, "the spending summary prices each report on its date");

// list: a finite stored amount (including 0) is kept; only a missing amount is recomputed
assert.equal(hasStoredBillableAmount(493.8), true);
assert.equal(hasStoredBillableAmount(0), true, "a priced 0 is still stored");
assert.equal(hasStoredBillableAmount(null), false);
assert.equal(hasStoredBillableAmount(undefined), false);
assert.equal(hasStoredBillableAmount(Number.NaN), false);

// spending summary revenue breakdown: rate in force on each report's date (not one current rate for every report)
const march = { itemCode: "METER_DRILLED", label: "Meters", unit: "meter", unitRate: 100, effectiveFrom: "2026-03-01", effectiveTo: "2026-03-31" };
const april = { itemCode: "METER_DRILLED", label: "Meters", unit: "meter", unitRate: 150, effectiveFrom: "2026-04-01", effectiveTo: null };
const datedRevenue = calculateProjectRevenueFromBillableLines({
  projectStart: "2020-01-01",
  activeRateItems: [march, april],
  approvedReports: [
    { date: "2026-03-15", billableLines: [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 10 }] },
    { date: "2026-04-15", billableLines: [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 10 }] }
  ]
});
assert.deepEqual(datedRevenue.lineItems.map((row) => [row.unitRate, row.quantity, row.revenue]).sort((a, b) => Number(a[0]) - Number(b[0])), [[100, 10, 1000], [150, 10, 1500]], "each report uses the rate in force on its date");
assert.equal(datedRevenue.totalRevenue, 2500);
const oldCurrentRate = calculateProjectRevenueFromBillableLines({
  activeRateItems: [april],
  approvedReports: [
    { date: "2026-03-15", billableLines: [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 10 }] },
    { date: "2026-04-15", billableLines: [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 10 }] }
  ]
});
assert.equal(oldCurrentRate.totalRevenue, 3000, "without projectStart the undated path still uses one current rate (the old behaviour, so this test would not catch a missing wiring)");
const beforeStartRevenue = calculateProjectRevenueFromBillableLines({
  projectStart: "2020-01-01",
  activeRateItems: [march],
  approvedReports: [{ date: "2019-12-31", billableLines: [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 10 }] }]
});
assert.deepEqual([beforeStartRevenue.totalRevenue, beforeStartRevenue.lineItems], [0, []], "a report dated before the project start is not billed in the breakdown");

// F-P1 / F-P3 shared legacy rule: recompute ONLY stored 0 + has billable lines + not before the project start
const L1 = [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 4 }];
const rate1: ReportRateRow[] = [{ itemCode: "METER_DRILLED", unit: "meter", unitRate: 100, effectiveFrom: null, effectiveTo: null }];
const rep = (o: Record<string, unknown>) => ({ billableAmount: 0, date: "2026-03-15", billableLines: L1, totalMetersDrilled: 4, ...o });
assert.equal(shouldRecomputeLegacyAmount(rep({}), "2020-01-01"), true, "stored 0 + lines: legacy never-priced row");
assert.equal(shouldRecomputeLegacyAmount(rep({ billableAmount: 12 }), "2020-01-01"), false, "non-zero stored: never recomputed");
assert.equal(shouldRecomputeLegacyAmount(rep({ billableAmount: "0.00" }), "2020-01-01"), true, "a Decimal-like zero counts as 0");
assert.equal(shouldRecomputeLegacyAmount(rep({ billableLines: [] }), "2020-01-01"), false, "no lines: stays 0");
assert.equal(shouldRecomputeLegacyAmount(rep({ date: "2019-12-31" }), "2020-01-01"), false, "before the project start: stays unpriced");
const ctx1 = { projectStart: "2020-01-01", rates: rate1, contractRatePerM: 7 };
assert.equal(reportBillableAmount(rep({}), ctx1), 400, "legacy row priced from its lines on its date");
assert.equal(reportBillableAmount(rep({ billableAmount: 12 }), ctx1), 12, "stored amount shown as stored even though the rate would give 400");
assert.equal(reportBillableAmount(rep({ billableLines: [] }), ctx1), 0, "no lines, stored 0: no contract fallback at read time");
assert.equal(reportBillableAmount(rep({ date: "2019-12-31" }), ctx1), 0);

const rev = (reports: Array<Record<string, unknown>>) => calculateProjectRevenueFromBillableLines({ approvedReports: reports as never, activeRateItems: [{ itemCode: "METER_DRILLED", label: "Drilled meters", unit: "meter", unitRate: 100 }], projectStart: "2020-01-01" });
const mk = (o: Record<string, unknown>) => ({ date: "2026-03-15", billableLines: L1, billableAmount: 400, ...o });
assert.equal(rev([mk({})]).totalRevenue, 400, "stored = lines x rate: no adjustment");
assert.deepEqual(rev([mk({})]).lineItems.map((r) => r.itemCode), ["METER_DRILLED"]);
const adj = rev([mk({ billableAmount: 1000 })]);
assert.equal(adj.totalRevenue, 1000, "F-P3: the breakdown adds up to the STORED amount");
assert.deepEqual(adj.lineItems.filter((r) => r.itemCode === "STORED_ADJUSTMENT").map((r) => r.revenue), [], "F-R3: an edited stored amount is carried by the report's own lines, no adjustment row");
assert.deepEqual(adj.lineItems.map((r) => [r.itemCode, r.quantity, r.unitRate, r.revenue]), [["METER_DRILLED", 4, 250, 1000]], "the row shows what was billed (1000 / 4 m), not today's card rate of 100");
// two lines: the stored amount is split in proportion to each line's value at the rate in force, to the cent, and adds up exactly
const twoRates = calculateProjectRevenueFromBillableLines({ projectStart: "2020-01-01", activeRateItems: [{ itemCode: "METER_DRILLED", label: "Drilled meters", unit: "meter", unitRate: 100 }, { itemCode: "WORK_TIME", label: "Work time", unit: "hour", unitRate: 50 }],
  approvedReports: [{ date: "2026-03-15", billableAmount: 100.01, billableLines: [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 1 }, { itemCode: "WORK_TIME", unit: "hour", quantity: 1 }, { itemCode: "WORK_TIME", unit: "hour", quantity: 1 }] }] });
assert.equal(twoRates.totalRevenue, 100.01, "split exactly");
assert.ok(!twoRates.lineItems.some((r) => r.itemCode === "STORED_ADJUSTMENT"));
assert.deepEqual(twoRates.lineItems.map((r) => r.itemCode).sort(), ["METER_DRILLED", "WORK_TIME"]);
// a contract-fallback report (no lines) and a report whose lines the card cannot match still need the adjustment row (nothing carries the amount)
assert.deepEqual(rev([mk({ billableAmount: 77.7, billableLines: [] })]).lineItems.map((r) => [r.itemCode, r.revenue]), [["STORED_ADJUSTMENT", 77.7]]);
assert.deepEqual(rev([mk({ billableAmount: 50, billableLines: [{ itemCode: "UNKNOWN", unit: "meter", quantity: 1 }] })]).lineItems.map((r) => [r.itemCode, r.revenue]), [["STORED_ADJUSTMENT", 50]]);
// mixed: an unedited report keeps its row at the card rate; the edited one is its own stored row; the total is the stored sum
const mixedEdit = rev([mk({}), mk({ billableAmount: 1000 })]);
assert.equal(mixedEdit.totalRevenue, 1400);
assert.deepEqual(mixedEdit.lineItems.map((r) => [r.itemCode, r.unitRate, r.revenue]).sort(), [["METER_DRILLED", 100, 400], ["METER_DRILLED", 250, 1000]]);
assert.equal(rev([mk({ billableAmount: 0 })]).totalRevenue, 400, "legacy never-priced row (stored 0, has lines): live price");
assert.equal(rev([mk({ billableAmount: 0, billableLines: [] })]).totalRevenue, 0, "stored 0 and no lines: 0");
assert.equal(rev([mk({ billableAmount: 0, date: "2019-12-31" })]).totalRevenue, 0, "before the project start: 0");
assert.equal(rev([mk({ billableAmount: 77.7, billableLines: [] })]).totalRevenue, 77.7, "a contract-fallback report (no lines) is in the breakdown total as stored");
assert.equal(rev([mk({ billableAmount: undefined })]).totalRevenue, 400, "no stored amount given: priced from the lines as before");

assert.match(fs.readFileSync("src/app/api/spending/summary/route.ts", "utf8"), /reportBillableAmount/, "F-P3: the spending summary uses the shared stored-amount helper");

console.log("billing live pricing lib passed: rate in force on the date and boundaries; NULL from = project start; before-start unpriced and flagged; no rate and unit mismatch unpriced (never a guess); held lines never USD; exact half-up; legacy fallback only without lines; list shows stored amount; PATCH keeps stored lines; spending breakdown uses the rate on each report date; routes use the helper");
