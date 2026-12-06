// Scout F-RA1 (qa/redesign-a-ff390f4.md): the plod "today" is the work date in Africa/Dar_es_Salaam, named explicitly, never the UTC date or the
// viewer's own zone. The form default, the /plod header and the /projects header all use the same day. No database.
process.env.TZ = "America/Chicago"; // a viewer far from the site: the answer must not depend on it
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { drillingWorkDate, PLOD_TIME_ZONE } from "../src/lib/drilling-shifts";
import { formatPlodToday } from "../src/lib/projects-list";

assert.equal(PLOD_TIME_ZONE, "Africa/Dar_es_Salaam");
// 5 Dec 2026 4:30 PM CST = 22:30 UTC = 6 Dec 01:30 in Dar es Salaam: UTC and Chicago say the 5th, the site says the 6th.
const evening = new Date("2026-12-05T22:30:00Z");
assert.equal(drillingWorkDate(evening), "2026-12-06", "form default: the Dar es Salaam date");
assert.equal(formatPlodToday(evening), "6 Dec 2026", "header: the same day as the form");
// 5 Dec 2026 2:00 PM CST = 20:00 UTC = 23:00 in Dar es Salaam: still the 5th everywhere.
const afternoon = new Date("2026-12-05T20:00:00Z");
assert.equal(drillingWorkDate(afternoon), "2026-12-05");
assert.equal(formatPlodToday(afternoon), "5 Dec 2026");
// 6 Dec 2026 00:30 UTC (5 Dec 6:30 PM CST): the UTC date is the 6th and so is Dar es Salaam (03:30).
assert.equal(formatPlodToday(new Date("2026-12-06T00:30:00Z")), "6 Dec 2026");

// Wiring: the form default comes from drillingWorkDate, and no plod/projects header formats "today" in the viewer's zone.
const utils = readFileSync("src/app/drilling-reports/drilling-reports-page-utils.tsx", "utf8");
assert.match(utils, /export function createEmptyForm[\s\S]{0,120}date: drillingWorkDate\(\)/, "form default date = drillingWorkDate()");
assert.match(readFileSync("src/lib/drilling-shifts.ts", "utf8"), /timeZone: PLOD_TIME_ZONE/, "drillingWorkDate uses the named zone");
for (const file of ["src/app/projects/page.tsx", "src/app/plod/plod-page-client.tsx"]) {
  const src = readFileSync(file, "utf8");
  assert.doesNotMatch(src, /formatLocalDay\(new Date\(\)\)/, `${file}: no viewer-zone "today"`);
  assert.doesNotMatch(src, /toISOString\(\)\.slice\(0, 10\)[^\n]*new Date\(\)/, `${file}: no UTC "today"`);
  assert.match(src, /formatPlodToday\(\)/, `${file}: header uses the plod day`);
}

console.log("redesign plod date: ok");
