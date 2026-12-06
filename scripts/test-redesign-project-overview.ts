// Redesign A slice 1 section 6: project overview, Simple and Detailed. No database.
// Scout F-RA8 (qa/redesign-a-ff390f4.md): the page follows the approved mockups (round1 after/project-simple-desktop.png, project-detailed-desktop.png,
// project-phone.png): the page title is the project name; ONE blue "Record drilling" (top right on a laptop, full width on a phone); Simple = profit
// card (with metres and rate) + a budget check card + a list of links; Detailed = the dashboard grid (KPI row, metres per week, budget ring, expenses,
// recent drilling reports, holes). No "Back to projects", no "Shift log / offline drilling" link under the button, no row of equal buttons.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { isClearPage } from "../src/lib/clear-pages";
import { budgetStatusLine, holeDepths, metresPerWeek, overviewStatusPill, projectOverviewLinks, recentReportRows } from "../src/lib/project-overview";

const failures: string[] = [];
const check = (label: string, fn: () => void) => {
  try { fn(); } catch (error) { failures.push(`${label}: ${(error as Error).message.split("\n")[0]}`); }
};

// ---- pure helpers ----
const keys = (money: boolean, canManage: boolean, shiftLog = false) => projectOverviewLinks({ projectId: "p 1", money, canManage, shiftLog }).map((l) => l.key);
check("links", () => {
  assert.deepEqual(keys(true, true), ["drilling-reports", "spending", "profit", "setup"]);
  assert.deepEqual(keys(false, false), ["drilling-reports", "spending"], "Field / costs OFF: no Profit link, no Setup link");
  assert.deepEqual(keys(true, false), ["drilling-reports", "spending", "profit"]);
  assert.deepEqual(keys(false, true), ["drilling-reports", "spending", "setup"], "costs OFF: Profit link gone even for a manager");
  assert.deepEqual(keys(false, false, true), ["drilling-reports", "spending", "shift-log"], "the offline shift log is a list row, not a small link under the button");
  const all = projectOverviewLinks({ projectId: "p 1", money: true, canManage: true, shiftLog: true });
  assert.match(all.find((l) => l.key === "profit")!.href, /^\/spending\/profit\?workspace=project&projectId=p%201$/);
  assert.match(all.find((l) => l.key === "setup")!.href, /editProjectId=p%201$/);
  assert.equal(all.find((l) => l.key === "shift-log")!.href, "/offline-drilling.html");
});
check("budget check line", () => {
  assert.equal(budgetStatusLine(null), null);
  assert.deepEqual(budgetStatusLine({ verdict: "ON_TRACK", headline: "Spending is within plan" }), { label: "On track", tone: "green", text: "Spending is within plan" });
  assert.equal(budgetStatusLine({ verdict: "AT_RISK", headline: "x" })!.tone, "red");
  assert.equal(budgetStatusLine({ verdict: "WATCH", headline: "x" })!.tone, "amber");
  assert.deepEqual([budgetStatusLine({ verdict: "INSUFFICIENT", headline: "x" })!.label, budgetStatusLine({ verdict: "INSUFFICIENT", headline: "x" })!.tone], ["Needs info", "amber"], "mockup pill");
});
const reports = [
  { date: "2026-11-30T00:00:00Z", holeNumber: "A-022", totalMetersDrilled: 11, workHours: 11, toMeter: 103, approvalStatus: "SUBMITTED" },
  { date: "2026-12-01T00:00:00Z", holeNumber: "A-022", totalMetersDrilled: 9, workHours: 10, toMeter: 92, approvalStatus: "APPROVED" },
  { date: "2026-12-02T00:00:00Z", holeNumber: "A-036", totalMetersDrilled: 14, workHours: 11.5, toMeter: 100, approvalStatus: "APPROVED" },
  { date: "2026-12-03T00:00:00Z", holeNumber: "A-036", totalMetersDrilled: 12, workHours: 11, toMeter: 112, approvalStatus: "APPROVED" },
  { date: "2026-11-16T00:00:00Z", holeNumber: "A-009", totalMetersDrilled: 20, workHours: 9, toMeter: 97, approvalStatus: "APPROVED" },
  { date: "2026-11-17T00:00:00Z", holeNumber: "A-009", totalMetersDrilled: 5, workHours: 2, toMeter: 50, approvalStatus: "REJECTED" }
];
check("metres per week (approved only, Monday weeks, gaps are 0)", () => {
  const week = metresPerWeek(reports);
  assert.deepEqual(week.labels, ["16 Nov", "23 Nov", "30 Nov"]);
  assert.deepEqual(week.values, [20, 0, 35]);
  assert.deepEqual(metresPerWeek([]), { labels: [], values: [] });
});
check("holes (deepest point per hole, rejected left out, shallow to deep share of the deepest)", () => {
  assert.deepEqual(holeDepths(reports), [
    { hole: "A-009", depth: 97, percent: (97 / 112) * 100 },
    { hole: "A-022", depth: 103, percent: (103 / 112) * 100 },
    { hole: "A-036", depth: 112, percent: 100 }
  ]);
});
check("recent drilling reports (newest first, plain dates, status pill)", () => {
  assert.deepEqual(recentReportRows(reports).map((r) => [r.date, r.hole, r.metres, r.hours, r.status, r.tone]), [
    ["3 Dec 2026", "A-036", "12 m", "11.0", "Approved", "green"],
    ["2 Dec 2026", "A-036", "14 m", "11.5", "Approved", "green"],
    ["1 Dec 2026", "A-022", "9 m", "10.0", "Approved", "green"],
    ["30 Nov 2026", "A-022", "11 m", "11.0", "Waiting", "amber"]
  ]);
});
check("status pill", () => {
  assert.deepEqual(overviewStatusPill("ACTIVE"), { label: "Active", tone: "green" });
  assert.deepEqual(overviewStatusPill("COMPLETED"), { label: "Completed", tone: "" });
});

// ---- the page ----
const page = readFileSync("src/app/projects/[projectId]/page.tsx", "utf8");
const record = readFileSync("src/app/projects/[projectId]/project-record-drilling.tsx", "utf8");
check("the overview draws the mockup header itself (no generic top bar saying Projects)", () => {
  assert.equal(isClearPage("/projects/abc"), true);
  assert.equal(isClearPage("/projects/setup"), false, "setup keeps the generic shell");
  assert.equal(isClearPage("/projects/abc/edit"), false);
  assert.match(page, /<ClearPageHeader[\s\S]{0,400}title=\{project\.name\}/, "page title is the project name");
  assert.match(page, /action=\{canRecordDrilling \? <ProjectRecordDrilling[^>]*variant="header"/, "laptop: Record drilling top right in the header");
});
check("one main action", () => {
  assert.equal((page.match(/<ProjectRecordDrilling/g) ?? []).length, 2, "header (laptop) + full width (phone), one visible per width");
  assert.match(page, /variant="phone"/);
  assert.match(record, /variant === "phone" \? "cl-btn lg"/, "phone: full-width 54px blue button");
  assert.doesNotMatch(record, /gf-btn-primary|Shift log \/ offline drilling/, "no old button, no small link under it");
  assert.doesNotMatch(page, /gf-btn-primary|gf-btn-secondary|Open Spending|Open Drilling reports|Edit project setup|Back to projects/, "no row of equal buttons, no back link");
  assert.doesNotMatch(page, /ProjectFinancialOverview/, "the old Budget Health + KPI block is replaced by the mockup grid");
});
const simpleAt = page.indexOf('data-testid="project-simple"');
const detailedAt = page.indexOf('data-testid="project-detailed"');
check("Simple: profit card, budget check, links", () => {
  assert.ok(simpleAt > 0 && detailedAt > simpleAt, "both layouts exist");
  const simple = page.slice(simpleAt, detailedAt);
  assert.match(simple, /\{money\.visible \? \(\s*<AccessGate permission="finance:view">\s*<ProjectSimpleMoney/, "money only when the server allows it");
  assert.match(simple, /data-testid="project-links"/);
  assert.match(simple, /data-testid="project-metres-card"/, "no-money viewers get the metres card instead");
  assert.doesNotMatch(simple, /formatCurrency|unitRate|ProjectCloseAction/, "Simple carries no raw money and no End project early");
});
check("Detailed: the dashboard grid", () => {
  const detailed = page.slice(detailedAt);
  assert.match(detailed, /<ProjectDetailedGrid/);
  assert.match(detailed, /money=\{money\.visible\}/);
  assert.match(detailed, /rateLabel=\{money\.visible \? /, "the contract rate text exists only when money is visible");
  const grid = readFileSync("src/app/projects/[projectId]/project-detailed-grid.tsx", "utf8");
  for (const title of ["Metres per week", "Budget", "Expenses", "Recent drilling reports", "Holes"]) assert.match(grid, new RegExp(`>${title}<`), `${title} card`);
  assert.match(grid, /if \(!money\) return/, "no money fetch without money");
  assert.match(grid, /\/api\/spending\/summary\?projectId=/);
  assert.match(detailed, /<details[\s\S]*More details/, "project details, billing setup and End project early sit behind More details");
});
check("money stays a server decision", () => {
  assert.match(page, /costsVisible = pageMoneyVisible\(session\.role, await canSeeCosts\(session\.role\)\)/);
  assert.ok(page.indexOf("canSeeCosts(session.role)") < page.indexOf("prisma.project.findUnique"));
  assert.doesNotMatch(page, /"Hidden"/, "the page never prints a Hidden dollar value");
  assert.match(page, /<DensityView simple=\{simple\} detailed=\{detailed\} \/>/);
  const simpleMoney = readFileSync("src/components/modules/project-simple-summary.tsx", "utf8");
  assert.match(simpleMoney, /Loading profit\.\.\./, "never a $0 before the figures arrive");
  assert.match(simpleMoney, /\/api\/spending\/summary\?projectId=/);
  assert.match(simpleMoney, /Profit so far/);
  assert.match(simpleMoney, /Budget check/);
});

if (failures.length) {
  console.error(`redesign project overview: ${failures.length} check(s) failed:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log("redesign project overview: ok");
