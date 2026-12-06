// Redesign A slice 1 section 7: the short plod form. No database: the stepper rules are pure; the form layout and the money rule are checked from source.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { canStepDown, canStepUp, HOURS_STEP, MAX_HOURS_PER_DAY, parseHoursText, stepHoursText, stepMetresText } from "../src/lib/plod-stepper";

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

// REWORK metres stepper (mockup "Metres drilled today" with - and +): whole metres, never below 0, no daily cap, keeps a typed decimal.
assert.equal(stepMetresText("12", 1), "13");
assert.equal(stepMetresText("12", -1), "11");
assert.equal(stepMetresText("", 1), "1");
assert.equal(stepMetresText("0", -1), "0", "never below 0");
assert.equal(stepMetresText("0.5", -1), "0");
assert.equal(stepMetresText("12.25", 1), "13.25");
assert.equal(stepMetresText("abc", 1), "1");

// Layout (source), the approved mockup (round1 after/plod-phone, plod-desktop): Day/Night segmented toggle, Rig and Hole dropdown cards, the big
// "Metres drilled today" card with - / + and the depth line, steppers for work, delay and standby hours (setup left out), a "More details" row,
// "Request stock", and a blue "Submit for approval".
const form = readFileSync("src/app/drilling-reports/drilling-report-entry-form-card.tsx", "utf8");
const primary = form.slice(form.indexOf('data-testid="plod-primary"'), form.indexOf('data-testid="plod-more-details"'));
assert.match(primary, /role="radiogroup" aria-label="Shift"/, "Day / Night is a segmented toggle");
assert.match(primary, /cl-seg/);
assert.match(primary, /<ClearSelectCard\s+label="Rig"/, "Rig dropdown card");
assert.match(primary, /<ClearSelectCard\s+label="Hole"/, "Hole dropdown card");
assert.match(form, /Start a new hole/, "the hole dropdown also starts a new hole");
assert.match(primary, /Metres drilled today/);
assert.match(primary, /text-\[56px\]/, "the metres figure is the big number");
assert.match(primary, /stepMetresText\(form\.metersDrilledToday, -1\)/);
assert.match(primary, /cl-round accent/, "the + is the blue round button");
assert.match(primary, /Depth \{formatNumber\(derivedFromMeter\)\} m → \{formatNumber\(derivedToMeter\)\} m/);
for (const label of ["Work hours", "Delay hours", "Standby hours"]) assert.match(primary, new RegExp(`<ClearHoursCard label="${label}"`), `${label} is a stepper card`);
assert.match(primary, /TODO\(setup-hours\)/, "the setup-hours slot is left out with its TODO");
assert.match(primary, /Delay reason/, "a delay still asks for its reason");
const more = form.slice(form.indexOf('data-testid="plod-more-details"'), form.indexOf('data-testid="plod-submit-bar"'));
assert.match(more, /More details/);
for (const kept of ["Lead operator", "Assistants", "Comments", "Approved consumables used today", "Rig moves \\(count\\)", "Shift start date"]) assert.match(more, new RegExp(kept), `${kept} sits under More details`);
assert.match(more, /triggerLabel="Request stock"/, "Request stock is the text link under More details");
assert.doesNotMatch(primary, /Lead operator|Assistants|Comments|Rig moves/, "crew, comments and the rig-move count are not on the short form");
assert.match(form, /data-testid="plod-submit-bar"/);
const submitBar = form.slice(form.indexOf('data-testid="plod-submit-bar"') - 300);
assert.match(submitBar, /fixed inset-x-0 bottom-0/, "Submit for approval is the sticky bar on a phone");
assert.match(submitBar, /cl-btn lg/, "Submit is the large blue button");
assert.match(form, /Submit for approval/);
assert.doesNotMatch(form, /gf-btn-primary|bg-black/, "no black buttons left on the plod form");
// rigMoves stays the move COUNT: it is not relabelled as Setup hours.
assert.doesNotMatch(form, /label="Setup hours"/, "no Setup hours stepper until setupHours exists in the tree (setup-standby billing branch)");
assert.match(form, /form\.rigMoves/);

// Money: the revenue preview is shown only to a viewer who may see money (finance:view and the toggle), never a $0 stand-in for a Field crew.
assert.match(form, /const moneyVisible = pageMoneyVisible\(role, costsVisible === true\)/);
const previewAt = form.indexOf("Estimated revenue (preview)");
assert.ok(previewAt > 0 && form.lastIndexOf("{moneyVisible ? (", previewAt) > form.lastIndexOf("</label>", previewAt), "the revenue preview sits inside the moneyVisible gate");
assert.equal((form.match(/formatCurrency\(/g) ?? []).length, 1, "the only currency on the form is the gated preview");

// The plod page: /plod (drilling:submit), a server guard, then the client page with the mockup header.
const plodPage = readFileSync("src/app/plod/page.tsx", "utf8");
assert.match(plodPage, /requirePagePermission\("drilling:submit"\)/);
const plodClient = readFileSync("src/app/plod/plod-page-client.tsx", "utf8");
assert.match(plodClient, /Log today&apos;s plod/);
assert.match(plodClient, /filled in for you, change only what differs/);
assert.match(plodClient, /usePlodEntryController\(/);
assert.match(plodClient, /lg:w-\[520px\]/, "the laptop form is the mockup's 520px column");

// The two places that open the form use the same card.
assert.match(readFileSync("src/app/spending/spending-drilling-entry-modal.tsx", "utf8"), /PlodFormFromController/);
assert.match(readFileSync("src/app/plod/plod-form-from-controller.tsx", "utf8"), /<DrillingReportEntryFormCard/);
assert.match(readFileSync("src/app/spending/spending-drilling-entry-modal.tsx", "utf8"), /usePlodEntryController\(/, "the modal and the page share one controller");
assert.match(readFileSync("src/app/drilling-reports/drilling-reports-page-view.tsx", "utf8"), /DrillingReportEntryFormCard/);

console.log("plod form: ok");
