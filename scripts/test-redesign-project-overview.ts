// Redesign A slice 1 section 6: project overview, Simple and Detailed. No database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { budgetStatusLine, projectOverviewLinks } from "../src/lib/project-overview";

// The links list: Drilling reports and Spending always; Profit only with money; Setup only for a manager.
const keys = (money: boolean, canManage: boolean) => projectOverviewLinks({ projectId: "p 1", money, canManage }).map((l) => l.key);
assert.deepEqual(keys(true, true), ["drilling-reports", "spending", "profit", "setup"]);
assert.deepEqual(keys(false, false), ["drilling-reports", "spending"], "Field / costs OFF: no Profit link, no Setup link");
assert.deepEqual(keys(true, false), ["drilling-reports", "spending", "profit"]);
assert.deepEqual(keys(false, true), ["drilling-reports", "spending", "setup"], "costs OFF: Profit link gone even for a manager");
const all = projectOverviewLinks({ projectId: "p 1", money: true, canManage: true });
assert.match(all.find((l) => l.key === "profit")!.href, /^\/spending\/profit\?workspace=project&projectId=p%201$/);
assert.match(all.find((l) => l.key === "setup")!.href, /editProjectId=p%201$/);

// Budget check = one status line.
assert.equal(budgetStatusLine(null), null);
assert.deepEqual(budgetStatusLine({ verdict: "ON_TRACK", headline: "Spending is within plan" }), { label: "On track", tone: "green", text: "Spending is within plan" });
assert.equal(budgetStatusLine({ verdict: "AT_RISK", headline: "x" })!.tone, "red");
assert.equal(budgetStatusLine({ verdict: "WATCH", headline: "x" })!.tone, "amber");
assert.equal(budgetStatusLine({ verdict: "INSUFFICIENT", headline: "x" })!.label, "Not enough information");

const page = readFileSync("src/app/projects/[projectId]/page.tsx", "utf8");
const simpleAt = page.indexOf('data-testid="project-simple"');
const detailedAt = page.indexOf('data-testid="project-detailed"');
assert.ok(simpleAt > 0 && detailedAt > simpleAt, "both layouts exist");
const simple = page.slice(simpleAt, detailedAt);
// Simple: Profit card first (money only), ONE Record drilling, links as a list, no row of equal buttons.
assert.ok(simple.indexOf("ProjectSimpleSummary") > 0 && simple.indexOf("ProjectSimpleSummary") < simple.indexOf("ProjectRecordDrilling"), "Profit card comes before the action");
assert.match(simple, /\{money\.visible \? \(\s*<AccessGate permission="finance:view">\s*<ProjectSimpleSummary/, "Profit card is omitted when costs are OFF");
assert.equal((simple.match(/<ProjectRecordDrilling/g) ?? []).length, 1, "one Record drilling");
assert.match(simple, /data-testid="project-links"/);
assert.doesNotMatch(simple, /Open Spending|Open Drilling reports|Edit project setup/, "no row of equal buttons in Simple");
assert.doesNotMatch(simple, /formatCurrency|billingRateItems|contractRate|unitRate|ProjectFinancialOverview/, "Simple carries no rate or raw money");
// Detailed: the full overview, money still behind the one server decision.
const detailed = page.slice(detailedAt);
assert.match(detailed, /money\.visible \? \(\s*<AccessGate permission="finance:view">\s*<ProjectFinancialOverview/);
assert.match(detailed, /\.\.\.\(money\.visible \? \[\["Contract rate"/, "no Hidden dollar row for a viewer without money access");
assert.doesNotMatch(page, /"Hidden"/, "the page never prints a Hidden dollar value");
assert.match(page, /<DensityView simple=\{simple\} detailed=\{detailed\} \/>/);
// the server decision still comes first and still shapes the query (the cost-toggle test pins the details)
assert.match(page, /costsVisible = pageMoneyVisible\(session\.role, await canSeeCosts\(session\.role\)\)/);
assert.ok(page.indexOf("canSeeCosts(session.role)") < page.indexOf("prisma.project.findUnique"));
// the Simple summary component only fetches the summary the Detailed card uses, and never paints a zero before it arrives
const summary = readFileSync("src/components/modules/project-simple-summary.tsx", "utf8");
assert.match(summary, /Loading profit\.\.\./);
assert.match(summary, /\/api\/spending\/summary\?projectId=/);
assert.match(summary, /Budget check/);

console.log("redesign project overview: ok");
