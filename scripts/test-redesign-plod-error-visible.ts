// Scout F-RA12 (Re-test ce5afa3): on a phone the plod form's error alert must be visible above the fixed "Submit for approval" bar, not hidden under it.
// No database. The browser check (Playwright at 390x844, alert top/bottom against the bar) is recorded in mc-forge-notes/redesign-a/rework/.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";

const failures: string[] = [];
const check = (label: string, fn: () => void) => {
  try { fn(); } catch (error) { failures.push(`${label}: ${(error as Error).message.split("\n")[0]}`); }
};
const card = readFileSync("src/app/drilling-reports/drilling-report-entry-form-card.tsx", "utf8");
const alertFile = "src/app/drilling-reports/plod-form-error.tsx";

check("the form uses a PlodFormError that scrolls itself into view", () => {
  assert.ok(existsSync(alertFile), "plod-form-error.tsx exists");
  const alert = readFileSync(alertFile, "utf8");
  assert.match(alert, /^"use client";/);
  assert.match(alert, /role="alert"/);
  assert.match(alert, /scrollIntoView\(\{ block: "center"/, "scrolls to the alert when it appears");
  assert.match(alert, /scroll-mb-/, "keeps clear of the fixed bar");
  assert.match(card, /<PlodFormError message=\{blockedReason\} saving=\{formSaving\} scroll=\{false\}/, "the refusal is also at the top of the form");
  assert.match(card, /<PlodFormError message=\{blockedReason\} saving=\{formSaving\} \/>/, "the refusal stays above the sticky submit bar");
  assert.doesNotMatch(card, /<div role="alert"/, "no bare alert left under the bar");
});
check("the On Hold refusal is shown in plain words", () => {
  const alert = readFileSync(alertFile, "utf8");
  assert.match(alert, /This project is \$\{status\}, so plods can't be added/);
  assert.match(alert, /Only ACTIVE projects can receive daily drilling reports/);
});
check("the form leaves room above the fixed bar on a phone", () => {
  assert.match(card, /pb-\[140px\] lg:pb-0|pb-36 lg:pb-0|pb-40 lg:pb-0/, "bottom padding on phones only (the bar is static on laptops)");
});

if (failures.length) {
  console.error(`redesign plod error visible: ${failures.length} check(s) failed:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log("redesign plod error visible: ok");
