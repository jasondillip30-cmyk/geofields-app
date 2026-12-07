import assert from "node:assert/strict";
import { drillingWorkDate, groupShiftReports, parseDrillingShift, recentShiftWeekStart, suggestedShiftStart, shiftCellKey, shiftWeek, type ShiftReport } from "../src/lib/drilling-shifts";

assert.deepEqual(parseDrillingShift(undefined), { value: undefined });
assert.deepEqual(parseDrillingShift("DAY"), { value: "DAY" });
assert.deepEqual(parseDrillingShift("NIGHT"), { value: "NIGHT" });
assert.ok(parseDrillingShift("day").error);
// GEV-6 F-OS6: explicit null (legacy offline rows) is treated like a missing shift; "" and other values are still refused.
assert.deepEqual(parseDrillingShift(null), { value: undefined });
assert.ok(parseDrillingShift("").error);
assert.equal(shiftWeek("2026-02-30"), null);
const midnight = new Date("2026-11-12T22:00:00Z");
assert.equal(drillingWorkDate(midnight), "2026-11-13");
assert.equal(shiftWeek(recentShiftWeekStart(midnight))?.days.at(-1), "2026-11-13");
assert.equal(shiftWeek("2026-12-29")?.days.at(-1), "2027-01-04");

const base: ShiftReport = {
  id: "1", date: "2026-11-12T00:00:00Z", shift: "NIGHT", rigId: "rig-1",
  rig: { rigCode: "QA-RIG" }, holeNumber: "QA-1", totalMetersDrilled: 8,
  workHours: 4, standbyHours: 1, delayHours: 0,
  delayReasonCategory: null, delayReasonNote: null, approvalStatus: "APPROVED"
};
const { cells, unclassified } = groupShiftReports([
  base, { ...base, id: "2", holeNumber: "QA-2", approvalStatus: "SUBMITTED" },
  { ...base, id: "3", shift: "DAY" }, { ...base, id: "4", shift: null },
  { ...base, id: "5", rigId: "rig-2" }
]);
assert.equal(cells.size, 3);
assert.deepEqual(cells.get(shiftCellKey("rig-1", "2026-11-12", "NIGHT"))?.map(({ id }) => id), ["1", "2"]);
assert.deepEqual(unclassified.map(({ id }) => id), ["4"]);
assert.deepEqual(suggestedShiftStart(new Date("2026-11-12T03:00:00Z")), { date: "2026-11-12", shift: "DAY" });  // 06:00 site
assert.deepEqual(suggestedShiftStart(new Date("2026-11-12T02:59:00Z")), { date: "2026-11-11", shift: "NIGHT" }); // 05:59 site, night that began the previous evening
assert.deepEqual(suggestedShiftStart(new Date("2026-11-12T14:59:00Z")), { date: "2026-11-12", shift: "DAY" });  // 17:59 site
assert.deepEqual(suggestedShiftStart(new Date("2026-11-12T15:00:00Z")), { date: "2026-11-12", shift: "NIGHT" }); // 18:00 site
assert.deepEqual(suggestedShiftStart(new Date("2026-11-12T22:00:00Z")), { date: "2026-11-12", shift: "NIGHT" }); // 01:00 next calendar day at the site
console.log("Drilling shift validation, site date, and grid grouping passed.");
