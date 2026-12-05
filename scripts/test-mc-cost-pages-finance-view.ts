// F-ST1 (Scout, wave2/stack 7f43984): the project and rig server pages showed money to a role whose costs were switched ON but which has no
// finance:view (STAFF). docs/cost-visibility.md: "ON never grants a permission a role does not have". Money on a page = finance:view AND the toggle.
import assert from "node:assert/strict";
import fs from "node:fs";

import { canAccess } from "../src/lib/auth/permissions";
import { DEFAULT_COST_VISIBILITY } from "../src/lib/cost-visibility";
import * as pages from "../src/lib/cost-visibility-pages";

const ROLES = ["ADMIN", "MANAGER", "OFFICE", "STAFF", "MECHANIC", "FIELD"] as const;
// the premise: the role matrix, not the toggle, decides who may ever see money
assert.deepEqual(ROLES.map((r) => canAccess(r, "finance:view")), [true, true, true, false, false, false], "STAFF/MECHANIC/FIELD have no finance:view");

// rig page: costs ON for every role (an Admin switched STAFF on): only the roles with finance:view see revenue, expenses, profit
assert.deepEqual(ROLES.map((r) => pages.rigFinancialsVisible(r, true)), [true, true, true, false, false, false], "rig: costs ON still shows STAFF no money");
assert.deepEqual(ROLES.map((r) => pages.rigFinancialsVisible(r, false)), [false, false, false, false, false, false], "rig: costs OFF hides money from everyone");
assert.deepEqual(ROLES.map((r) => pages.rigFinancialsVisible(r, DEFAULT_COST_VISIBILITY[r])), [true, true, true, false, false, false], "rig: the defaults");

// project page: the same decision, one helper
const visible = (pages as unknown as { pageMoneyVisible?: (role: string, costs: boolean) => boolean }).pageMoneyVisible;
assert.equal(typeof visible, "function", "one shared decision helper (pageMoneyVisible)");
assert.deepEqual(ROLES.map((r) => visible!(r, true)), [true, true, true, false, false, false], "project: costs ON still shows STAFF no money");
assert.deepEqual(ROLES.map((r) => visible!(r, false)), [false, false, false, false, false, false]);
assert.equal(visible!("", true), false, "no role: no money");
assert.equal(visible!("NOT_A_ROLE", true), false, "unknown role: no money");

// the pages use it, and decide BEFORE the query (so no rate or amount is read for STAFF)
const projectPage = fs.readFileSync("src/app/projects/[projectId]/page.tsx", "utf8");
assert.match(projectPage, /costsVisible = pageMoneyVisible\(session\.role, await canSeeCosts\(session\.role\)\)/, "project page: finance:view AND the toggle");
assert.ok(projectPage.indexOf("pageMoneyVisible(session.role") < projectPage.indexOf("prisma.project.findUnique"), "decided before the project query");
const rigPage = fs.readFileSync("src/app/rigs/[rigId]/page.tsx", "utf8");
assert.match(rigPage, /hideFinancials = !rigFinancialsVisible\(role, await canSeeCosts\(role\)\)/, "rig page uses the shared decision");
assert.ok(rigPage.indexOf("rigFinancialsVisible(role") < rigPage.indexOf("prisma.drillReport.findMany"), "decided before the report query");

// STAFF with costs ON gets the same query shape as costs OFF: no money field is selected
assert.deepEqual(pages.projectPageQuery(visible!("STAFF", true)), pages.projectPageQuery(false), "STAFF + ON: the project query selects no money");
assert.deepEqual(pages.rigPageDrillReportSelect(!pages.rigFinancialsVisible("STAFF", true)), pages.rigPageDrillReportSelect(true), "STAFF + ON: the rig query selects no amounts");
console.log("cost pages finance:view passed: money on the project and rig pages needs finance:view AND costs ON (STAFF + ON sees none; MANAGER/OFFICE/ADMIN unchanged)");
