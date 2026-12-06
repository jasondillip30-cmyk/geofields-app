// Scout F-RA13 (Re-test ce5afa3): the approvals filter pills are fully readable at 390px. The row used to scroll sideways with the last pill cut off;
// on a phone the pills now wrap onto a second line (nothing hidden off to the side), on a laptop they stay one row. No database. Browser check:
// mc-forge-notes/redesign-a/rework/retest-probe.cjs pills.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const failures: string[] = [];
const check = (label: string, fn: () => void) => {
  try { fn(); } catch (error) { failures.push(`${label}: ${(error as Error).message.split("\n")[0]}`); }
};
const card = readFileSync("src/app/approvals/approvals-workspace-card.tsx", "utf8");
const group = card.match(/<div role="group" aria-label="Choose an approval queue" className="([^"]*)"/)?.[1] ?? "";

check("phone: the pill group wraps instead of scrolling sideways", () => {
  assert.match(group, /max-lg:flex-wrap/, "wraps on phones");
  assert.match(group, /max-lg:rounded-\[22px\]/, "a wrapped group keeps soft corners");
  assert.doesNotMatch(group, /(^|\s)overflow-x-auto/, "no sideways scroll on a phone (only from lg up, if at all)");
});
check("every pill keeps its full name and 44px height on a phone", () => {
  assert.match(card, /className="whitespace-nowrap max-lg:!min-h-\[44px\]"/);
  assert.match(card, /\{filter\.label\} \{loading \? "" : formatNumber\(counts\[filter\.key\]\)\}/);
});

if (failures.length) {
  console.error(`redesign approvals pills: ${failures.length} check(s) failed:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log("redesign approvals pills: ok");
