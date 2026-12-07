// Redesign A slice 1 section 7: the project list. No database. The old /projects page always fetched /api/revenue/summary and /api/expenses/analytics and
// painted Revenue / Cost / Profit tiles and columns, turning a 403 or a missing payload into $0 (the leak in the picture run). Now money is fetched and drawn
// only for a viewer with finance:view AND costs ON; everyone else gets cards (name, client, rig, last plod date) with "Log today's plod", and metres.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { formatPlodDate, formatLocalDay, latestPlodDateByProject, projectRigLine } from "../src/lib/projects-list";

// dates as "2 Dec 2026"
assert.equal(formatPlodDate("2026-12-02"), "2 Dec 2026");
assert.equal(formatPlodDate("2026-12-02T00:00:00.000Z"), "2 Dec 2026");
assert.equal(formatPlodDate("2026-01-09T23:59:59.000Z"), "9 Jan 2026");
assert.equal(formatPlodDate(null), null);
assert.equal(formatPlodDate("not a date"), null);
// last plod per project: newest wins; rows without a project or a date are skipped; no amount field is read
const latest = latestPlodDateByProject([
  { projectId: "a", date: "2026-11-30T00:00:00.000Z" },
  { projectId: "a", date: "2026-12-02T00:00:00.000Z" },
  { projectId: "a", date: "2026-12-01T00:00:00.000Z" },
  { projectId: "b", date: "2026-10-01T00:00:00.000Z" },
  { projectId: 7, date: "2026-12-05" },
  { projectId: "c", date: "garbage" },
  { projectId: "d" }
]);
assert.deepEqual([...latest.entries()], [["a", "2026-12-02T00:00:00.000Z"], ["b", "2026-10-01T00:00:00.000Z"]]);
assert.doesNotMatch(readFileSync("src/lib/projects-list.ts", "utf8").split("\n").filter((l) => !l.trim().startsWith("//") && !l.trim().startsWith("*") && !l.trim().startsWith("/**")).join("\n"), /billable|revenue|amount|rate|profit|cost/i, "the helper never touches a money field");

const page = readFileSync("src/app/projects/page.tsx", "utf8");
// 1. the money endpoints are called only with money access
assert.match(page, /const moneyVisible = pageMoneyVisible\(role, costsVisible === true\)/);
assert.match(page, /moneyVisible \? fetch\(`\/api\/revenue\/summary/, "revenue endpoint only with money access");
assert.match(page, /moneyVisible \? fetch\(`\/api\/expenses\/analytics/, "expense analytics endpoint only with money access");
assert.equal((page.match(/\/api\/revenue\/summary/g) ?? []).length, 1);
assert.equal((page.match(/\/api\/expenses\/analytics/g) ?? []).length, 1);
// 2. every place that formats a money value sits inside a moneyVisible branch (the page, and the gated module it renders the list money
//    through since the launch release: src/app/projects/projects-money-view.tsx, rendered per role in test-projects-page-money-gate.ts)
const moneyView = readFileSync("src/app/projects/projects-money-view.tsx", "utf8");
for (const [file, source] of [["page.tsx", page], ["projects-money-view.tsx", moneyView]] as const) {
  const lines = source.split("\n");
  lines.forEach((line, i) => {
    if (!/formatCurrency\(|formatProjectContractRateDisplay\(/.test(line) || /^import /.test(line)) return;
    const window = lines.slice(Math.max(0, i - 40), i + 1).join("\n");
    assert.match(window, /moneyVisible/, `${file} line ${i + 1} formats money outside a moneyVisible branch: ${line.trim()}`);
  });
}
// 3. no hidden or missing value is formatted as a zero stand-in for a viewer without money
const registerInPage = /\.\.\.\(moneyVisible \? \["Revenue", "Cost", "Profit"\] : \["Last plod"\]\)/.test(page);
const registerViaModule = /\.\.\.projectRegisterMoneyColumns\(moneyVisible\)/.test(page) && /return moneyVisible \? \["Revenue", "Cost", "Profit"\] : \["Last plod"\];/.test(moneyView);
assert.ok(registerInPage || registerViaModule, "register: money columns only with money access");
assert.match(page, /<StatStrip\s+phoneCols=\{3\}/, "project totals share one three-column phone strip");
assert.match(page, /items=\{projectStripItems\(\{\s*moneyVisible,\s*density,/, "the strip uses the gated builder");
assert.match(page, /<ProjectCostsNote moneyVisible=\{moneyVisible\} density=\{density\}/);
assert.match(moneyView, /moneyVisible && density === "detailed"/, "strip money requires money access and Detailed");
assert.match(moneyView, /!moneyVisible \|\| density === "detailed"/, "metres keep the existing density gate");
assert.doesNotMatch(page, /\bMetricCard\b/);
assert.match(page, /\.\.\.\(moneyVisible \? \[\["Contract rate"/, "project profile: contract rate row only with money access");
// 4. cards: name, client, rig, last plod date, metres, and the plod action
for (const needle of ["Last plod", "Metres", "Log today&apos;s plod", "data-testid=\"project-cards\"", "canLogPlod"]) assert.ok(page.includes(needle), needle);
assert.match(page, /density === "simple" \?/, "Simple (and every phone) shows the cards; Detailed keeps the register");
// 5. only the first card is the solid blue button (mockup .btn); the rest are the grey pill (.btn.grey)
assert.match(page, /index === 0 \? "cl-btn" : "cl-btn grey"/);

// REWORK (mockup landing-phone / landing-desktop): the crew list. Header "Projects" + "Pick a project to log today's plod · <today>", one card per
// project (name, client · rigs, Active pill, "Last plod <date>", Log today's plod), a 720px column on laptop, and the button opens the /plod page.
assert.equal(formatLocalDay(new Date(2026, 11, 5, 21, 30)), "5 Dec 2026", "today in the viewer's own zone, not UTC");
assert.equal(projectRigLine({ client: { name: "Test Client A" }, assignedRig: { rigCode: "Test Rig A" }, backupRig: { rigCode: "Test Rig B" } }), "Test Client A · Test Rig A · Test Rig B");
assert.equal(projectRigLine({ client: null, assignedRig: { rigCode: "Test Rig C" }, backupRig: null }), "Test Rig C");
assert.match(page, /data-testid="crew-project-list"/);
assert.match(page, /Pick a project to log today&apos;s plod · \{formatPlodToday\(\)\}/, "Scout F-RA1: the header day is the plod work day");
assert.match(page, /lg:w-\[720px\]/);
assert.match(page, /href=\{`\/plod\?projectId=\$\{/, "Log today's plod opens the plod page");
assert.doesNotMatch(page, /<PlodEntry/, "no modal plod form on the list any more");
assert.match(page, /<ClearPageHeader/);

console.log("redesign projects list: ok");
