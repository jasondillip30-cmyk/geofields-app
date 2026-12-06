// Safety hours and rates screen: formatting, permission gating, and nav placement. Pure (no DB).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  canManageSafetyHours,
  canManageSafetyHoursFromRates,
  confirmDeleteHoursMessage,
  formatHoursPeriod,
  formatSafetyRate,
  hoursMutationError,
  hoursScopeLabel,
  hoursSourceLabel,
  shouldScrollHoursBanner,
  showHoursEditor,
  utcMonthPeriod
} from "../src/lib/safety/hours-screen";
import { navItems } from "../src/lib/navigation";
import { MODE_VISIBLE_NAV_LABELS } from "../src/lib/workspace-mode";
import { iconMap, navGroups } from "../src/lib/sidebar-nav";

assert.equal(formatSafetyRate("n/a"), "n/a");
assert.equal(formatSafetyRate(null), "n/a");
assert.equal(formatSafetyRate(undefined), "n/a");
assert.equal(formatSafetyRate(""), "n/a");
assert.equal(formatSafetyRate("12.50"), "12.50");
assert.notEqual(formatSafetyRate(null), "0");
assert.notEqual(formatSafetyRate("n/a"), "0.00");

assert.equal(formatHoursPeriod("2026-03-01", "2026-03-31"), "2026-03-01 to 2026-03-31");
assert.equal(hoursScopeLabel(null), "Whole company");
assert.equal(hoursScopeLabel("prj_1", "North pit"), "North pit");
assert.equal(hoursScopeLabel("prj_1"), "One project");
assert.equal(hoursSourceLabel("MANUAL"), "Manual");
assert.equal(hoursSourceLabel("TIMESHEET"), "Timesheet");
assert.equal(hoursSourceLabel("CREW_HOURS"), "Crew hours");
assert.equal(hoursSourceLabel(null), "—");

assert.deepEqual(utcMonthPeriod(new Date("2026-12-04T18:30:00.000Z")), { periodStart: "2026-12-01", periodEnd: "2026-12-31" });
assert.deepEqual(utcMonthPeriod(new Date("2026-02-01T00:00:00.000Z")), { periodStart: "2026-02-01", periodEnd: "2026-02-28" });

assert.equal(canManageSafetyHours({ role: "ADMIN", canReview: false }), true, "Admin may manage hours even if not flagged reviewer");
assert.equal(canManageSafetyHours({ role: "MANAGER", canReview: true }), true);
assert.equal(canManageSafetyHours({ role: "MANAGER", canReview: false }), false);
assert.equal(canManageSafetyHours({ role: "OFFICE", canReview: false }), false);
assert.equal(canManageSafetyHours({ role: "FIELD", canReview: false }), false);
assert.equal(canManageSafetyHours({ role: "STAFF", canReview: false }), false);

assert.equal(showHoursEditor("ADMIN", false), false, "hide the editor until the server says so");
assert.equal(showHoursEditor("FIELD", false), false);
assert.equal(showHoursEditor("FIELD", true), true, "the server flag is what the screen follows");
assert.equal(showHoursEditor("ADMIN", undefined), false, "fail closed while the flag is loading");
assert.equal(canManageSafetyHoursFromRates({ canManageHours: true }), true);
assert.equal(canManageSafetyHoursFromRates({ canManageHours: false }), false);
assert.equal(canManageSafetyHoursFromRates({}), false);

assert.match(hoursMutationError(403, "Only an Admin or a safety reviewer can manage hours worked."), /Admin or a safety reviewer/);
assert.match(hoursMutationError(409, "Someone saved this period just now. Refresh and try again."), /Refresh and try again/);
assert.equal(hoursMutationError(409, ""), "Someone saved this period just now. Refresh and try again.");
assert.equal(hoursMutationError(403, null), "Only an Admin or a safety reviewer can manage hours worked.");
assert.match(confirmDeleteHoursMessage("2026-03-01", "2026-03-31", "Whole company"), /2026-03-01 to 2026-03-31 \(Whole company\)/);
assert.match(confirmDeleteHoursMessage("2026-03-01", "2026-03-31", "Whole company"), /n\/a/);

const hoursNav = navItems.find((item) => item.href === "/safety-incidents/hours");
const incidentsNav = navItems.find((item) => item.href === "/safety-incidents");
assert.equal(hoursNav?.label, "Hours and rates");
assert.equal(hoursNav?.permission, "safety:report");
assert.equal(incidentsNav?.permission, "safety:report");
assert.ok(iconMap["Hours and rates"], "sidebar icon sits with the safety item");
// Redesign A renamed the sidebar groups; the intent (Hours and rates directly after Safety Incidents) is unchanged.
const core = navGroups.find((group) => group.labels.includes("Safety Incidents"))?.labels ?? [];
assert.equal(core[core.indexOf("Safety Incidents") + 1], "Hours and rates", "nav entry is next to Safety Incidents");

for (const [mode, labels] of Object.entries(MODE_VISIBLE_NAV_LABELS)) {
  assert.equal(labels.includes("Hours and rates"), labels.includes("Safety Incidents"), `${mode}: hours nav only where safety nav already exists`);
}

assert.equal(shouldScrollHoursBanner("Enter hours worked", ""), true, "an error is scrolled into view");
assert.equal(shouldScrollHoursBanner("", "Hours worked saved."), true, "a success notice is scrolled into view");
assert.equal(shouldScrollHoursBanner("", ""), false);
assert.equal(shouldScrollHoursBanner(null, undefined), false);
const pageSource = readFileSync(new URL("../src/app/safety-incidents/hours/page.tsx", import.meta.url), "utf8");
assert.match(pageSource, /scrollIntoView/, "the page scrolls the banners into view");
assert.match(pageSource, /shouldScrollHoursBanner\(error, notice\)/);

console.log("safety hours screen passed: n/a formatting, Admin/reviewer gate, 403/409 messages, nav only next to Safety Incidents");
