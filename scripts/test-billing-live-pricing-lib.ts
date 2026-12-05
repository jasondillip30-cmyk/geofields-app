// Wave 2 live pricing (dec4 §2), pure part: priceReportBillable (the rate in force on the report date, exact half-up money, unpriced results, held lines,
// legacy contract fallback) and that the live routes use it. SYNTHETIC data only. No database (routes: test-mc-live-pricing-db).
import assert from "node:assert/strict";
import fs from "node:fs";

import { priceReportBillable, type ReportRateRow } from "../src/lib/billing/report-billable";

const rate = (o: Partial<ReportRateRow> = {}): ReportRateRow => ({ itemCode: "METER_DRILLED", unit: "meter", unitRate: 100, effectiveFrom: null, effectiveTo: null, originalCurrency: null, fxRate: null, ...o });
const price = (o: Partial<Parameters<typeof priceReportBillable>[0]> = {}) => priceReportBillable({
  reportDate: "2026-03-15", projectStart: "2020-01-01", lines: [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 10 }], rates: [rate()], metres: 10, contractRatePerM: 7, ...o
});

// rate on the date; NULL from = project start
assert.deepEqual(price(), { amount: "1000.00", basis: "LINES", noRate: [], unitMismatch: [], held: [] });
assert.equal(price({ reportDate: "2020-01-01" }).amount, "1000.00", "NULL from: in force from the project start day");
assert.deepEqual([price({ reportDate: "2019-12-31" }).amount, price({ reportDate: "2019-12-31" }).noRate], ["0.00", ["METER_DRILLED"]], "before the project start: no rate in force, no guess");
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
  assert.match(src, /priceReportBillable\(/, `${name} prices with the rate in force`);
  assert.doesNotMatch(src, /calculateDrillReportBillableAmount/, `${name} no longer uses the undated calculator`);
  assert.match(src, /reportRateSelect/, `${name} reads the effective dates`);
}
assert.match(post, /ratesByProject/, "the list recomputes per report date");
console.log("billing live pricing lib passed: rate in force on the date and boundaries; NULL from = project start; no rate and unit mismatch unpriced (never a guess); held lines never USD; exact half-up; legacy fallback only without lines; routes use the helper");
