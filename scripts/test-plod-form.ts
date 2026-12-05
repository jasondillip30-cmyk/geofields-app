// Redesign A slice 1 section 7: the short plod form. No database: the stepper rules are pure; the form layout and the money rule are checked from source.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { canStepDown, canStepUp, HOURS_STEP, MAX_HOURS_PER_DAY, parseHoursText, stepHoursText } from "../src/lib/plod-stepper";

// Stepper maths: half-hour steps, never below 0 or above 24, blank is 0, two decimals at most.
assert.equal(HOURS_STEP, 0.5);
assert.equal(MAX_HOURS_PER_DAY, 24);
assert.equal(stepHoursText("", 1), "0.5");
assert.equal(stepHoursText("0", -1), "0", "never below 0");
assert.equal(stepHoursText("0.5", -1), "0");
assert.equal(stepHoursText("7.5", 1), "8");
assert.equal(stepHoursText("8", -1), "7.5");
assert.equal(stepHoursText("23.75", 1), "24", "capped at a day");
assert.equal(stepHoursText("24", 1), "24");
assert.equal(stepHoursText("1.337", 1), "1.84", "two decimals");
assert.equal(stepHoursText("abc", 1), "0.5", "not a number counts as 0");
assert.equal(stepHoursText("-3", 1), "0.5", "a negative counts as 0");
assert.equal(stepHoursText(null, 1), "0.5");
assert.equal(parseHoursText(" 2.5 "), 2.5);
assert.equal(parseHoursText("Infinity"), 0);
assert.equal(canStepDown("0"), false);
assert.equal(canStepDown("0.5"), true);
assert.equal(canStepUp("24"), false);
assert.equal(canStepUp("23.5"), true);

// Layout (source): Metres today is the big input, hours are steppers, the rest sits under More details, Submit is sticky on a phone.
const form = readFileSync("src/app/drilling-reports/drilling-report-entry-form-card.tsx", "utf8");
const primary = form.slice(form.indexOf('data-testid="plod-primary"'), form.indexOf('data-testid="plod-more-details"'));
assert.match(primary, /Metres today/);
assert.match(primary, /text-4xl/, "Metres today is the big input");
for (const label of ["Work hours", "Delay hours", "Standby hours"]) assert.match(primary, new RegExp(`<HoursStepper label="${label}"`), `${label} is a stepper`);
assert.match(primary, /Delay reason/, "a delay still asks for its reason");
const more = form.slice(form.indexOf('data-testid="plod-more-details"'), form.indexOf('data-testid="plod-submit-bar"'));
assert.match(more, /More details/);
for (const kept of ["Lead operator", "Assistants", "Hole progression", "Comments", "Approved consumables used today", "Rig moves \\(count\\)"]) assert.match(more, new RegExp(kept), `${kept} sits under More details`);
assert.doesNotMatch(primary, /Lead operator|Assistants|Comments|Rig moves/, "crew, comments and the rig-move count are not on the short form");
assert.match(form, /data-testid="plod-submit-bar"/);
assert.match(form.slice(form.indexOf('data-testid="plod-submit-bar"') - 200), /sticky bottom-0/, "Submit for approval is sticky on a phone");
assert.match(form, /Submit for approval/);
// rigMoves stays the move COUNT: it is not relabelled as Setup hours.
assert.doesNotMatch(form, /label="Setup hours"/, "no Setup hours stepper until setupHours exists in the tree (setup-standby billing branch)");
assert.match(form, /form\.rigMoves/);

// Money: the revenue preview is shown only to a viewer who may see money (finance:view and the toggle), never a $0 stand-in for a Field crew.
assert.match(form, /const moneyVisible = pageMoneyVisible\(role, costsVisible === true\)/);
const previewAt = form.indexOf("Estimated revenue (preview)");
assert.ok(previewAt > 0 && form.lastIndexOf("{moneyVisible ? (", previewAt) > form.lastIndexOf("</label>", previewAt), "the revenue preview sits inside the moneyVisible gate");
assert.equal((form.match(/formatCurrency\(/g) ?? []).length, 1, "the only currency on the form is the gated preview");

// The two places that open the form use the same card.
assert.match(readFileSync("src/app/spending/spending-drilling-entry-modal.tsx", "utf8"), /DrillingReportEntryFormCard/);
assert.match(readFileSync("src/app/drilling-reports/drilling-reports-page-view.tsx", "utf8"), /DrillingReportEntryFormCard/);

console.log("plod form: ok");
