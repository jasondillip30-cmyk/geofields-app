// Scout F-RA7 (qa/redesign-a-ff390f4.md): every phone tap target is at least 44px. No database; the browser probe
// (mc-forge-notes/redesign-a/rework/taps2.cjs, elementFromPoint at 390px) is the end-to-end check, this pins the source that makes the boxes 44px.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const failures: string[] = [];
const check = (label: string, fn: () => void) => {
  try { fn(); } catch (error) { failures.push(`${label}: ${(error as Error).message.split("\n")[0]}`); }
};
const read = (file: string) => readFileSync(file, "utf8");

check("phone: text and light buttons get a real 44px box (not only an invisible one)", () => {
  const css = read("src/app/globals.css");
  assert.match(css, /@media \(max-width: 1023px\) \{[^}]*\.cl-btn\.text,\s*\.cl-btn\.light \{[^}]*height: 44px/, "phone rule for .cl-btn.text / .cl-btn.light");
});
check("approvals filter pills: 44px on a phone (the scrolling row clips an invisible hit box)", () => {
  assert.match(read("src/app/approvals/approvals-workspace-card.tsx"), /className="whitespace-nowrap max-lg:!min-h-\[44px\]"/);
});
check("safety: Report an incident summary is a 44px row", () => {
  assert.match(read("src/app/safety-incidents/safety-report-form.tsx"), /<summary className="flex min-h-\[44px\] cursor-pointer items-center font-semibold">Report an incident<\/summary>/);
});
check("Office projects: Create project is a 46px pill", () => {
  const page = read("src/app/projects/page.tsx");
  assert.match(page, /href="\/projects\/setup"\s*className="cl-btn grey"/);
  assert.doesNotMatch(page, /style=\{\{ height: 42 \}\}/, "Log today's plod keeps the mockup 46px, not 42px");
});
check("Office projects: the project-name link on the Office cards is a 44px row (truncate clips an invisible hit box)", () => {
  assert.match(read("src/app/projects/page.tsx"), /className="relative -my-2 block truncate py-2 text-lg font-semibold text-clear-text"/);
});
check("project overview: no 18-20px links (back link and shift log)", () => {
  const page = read("src/app/projects/[projectId]/page.tsx");
  const record = read("src/app/projects/[projectId]/project-record-drilling.tsx");
  assert.doesNotMatch(page + record, /Back to projects|Shift log \/ offline drilling/);
  assert.match(page, /className="cl-hit inline-flex min-h-\[44px\] items-center/, "the Projects back link is a 44px row");
});

if (failures.length) {
  console.error(`redesign tap targets: ${failures.length} check(s) failed:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log("redesign tap targets: ok");
