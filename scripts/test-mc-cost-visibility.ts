// Wave 2, dec4 spec §1 cost toggle on a real Postgres, SYNTHETIC data only. Proves: role defaults (ON Admin/Manager/Office, OFF others);
// Admin-only, reasoned, audited, versioned changes (409 on a stale value); hiding costs denies money APIs (finance:view) server-side, redacts
// the audit log and drilling report money, and the session tells screens; showing costs never grants a page a role cannot already open;
// an Admin who hides the Admin role keeps the setting and can turn it back on; company B is independent.
import assert from "node:assert/strict";
import { PrismaClient, type UserRole } from "@prisma/client";

import * as costRoute from "../src/app/api/admin/cost-visibility/route";
import * as revenue from "../src/app/api/revenue/summary/route";
import * as auditLogs from "../src/app/api/audit-logs/route";
import * as session from "../src/app/api/auth/session/route";
import * as reports from "../src/app/api/drilling-reports/route";
import * as reportById from "../src/app/api/drilling-reports/[reportId]/route";
import * as reportStatus from "../src/app/api/drilling-reports/[reportId]/status/route";
import * as projectsApi from "../src/app/api/projects/route";
import * as commercials from "../src/app/api/projects/[projectId]/commercials/route";
import * as changeOrders from "../src/app/api/projects/[projectId]/commercials/change-orders/route";
import * as invoices from "../src/app/api/projects/[projectId]/invoices/route";
import * as payments from "../src/app/api/projects/[projectId]/invoices/[invoiceId]/payments/route";
import * as offlineApi from "../src/app/api/offline-drilling/route";
import * as summaryReport from "../src/app/api/summary-report/route";
import * as dashboard from "../src/app/api/dashboard/summary/route";
import * as expensesApi from "../src/app/api/expenses/route";
import * as invExpenses from "../src/app/api/inventory/expenses/route";
import * as expenseById from "../src/app/api/expenses/[expenseId]/route";
import * as expenseAnalytics from "../src/app/api/expenses/analytics/route";
import { canAccess } from "../src/lib/auth/permissions";
import { canAccessWithCosts, DEFAULT_COST_VISIBILITY, redactCostFields } from "../src/lib/cost-visibility";
import fs from "node:fs";
import { projectPageMoney, projectPageQuery, rigFinancialsVisible, rigPageDrillReportSelect } from "../src/lib/cost-visibility-pages";
import { dashboardFinancialKpiValues, normalizeDashboardSummaryPayload } from "../src/components/dashboard/company-dashboard-helpers";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const B = "cmp_cost_b";
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function main() {
  // ---- pure ----
  assert.deepEqual(DEFAULT_COST_VISIBILITY, { ADMIN: true, MANAGER: true, OFFICE: true, STAFF: false, MECHANIC: false, FIELD: false });
  assert.equal(canAccessWithCosts("FIELD", "finance:view", true), false, "showing costs never grants finance:view");
  assert.equal(canAccessWithCosts("OFFICE", "finance:view", false), false);
  assert.equal(canAccessWithCosts("OFFICE", "finance:view", undefined), true, "not loaded yet: role default");
  assert.equal(canAccessWithCosts("OFFICE", "drilling:view", false), true, "non-cost permissions untouched");
  const when = new Date("2026-01-01T00:00:00Z");
  assert.deepEqual(redactCostFields({ amount: 1, total: 2, price: 3, fxRate: 4, n: 5 }, false), { amount: "hidden", total: "hidden", price: "hidden", fxRate: "hidden", n: 5 }, "generic money names are cost keys");
  assert.deepEqual(redactCostFields({ a: { billableAmount: 5, at: when }, list: [{ unitRate: 1 }] }, false), { a: { billableAmount: "hidden", at: when }, list: [{ unitRate: "hidden" }] }, "dates kept, nested keys hidden");

  // ---- server pages (Sentinel): money is left out on the server, not only hidden by a client gate ----
  const pj = { contractRatePerM: 85, billingRateItems: [{ unit: "meter", unitRate: 120 }] };
  assert.deepEqual([projectPageMoney(pj, true).visible, projectPageMoney(pj, true).primaryContractRate, projectPageMoney(pj, true).rateOf(pj.billingRateItems[0])], [true, 120, 120]);
  assert.deepEqual([projectPageMoney(pj, false).visible, projectPageMoney(pj, false).primaryContractRate, projectPageMoney(pj, false).rateOf(pj.billingRateItems[0])], [false, null, null], "hidden: no rate reaches the page");
  assert.deepEqual(["ADMIN", "MANAGER", "OFFICE", "STAFF"].map((r) => rigFinancialsVisible(r, false)), [false, false, false, false], "a forced-OFF Admin gets no rig revenue/expenses/profit");
  assert.deepEqual(["ADMIN", "MANAGER", "OFFICE", "STAFF", "MECHANIC", "FIELD"].map((r) => rigFinancialsVisible(r, true)), [true, true, true, false, false, false], "Mechanic/Field rule unchanged; F-ST1: STAFF has no finance:view, so costs ON still shows no money");
  const projectPage = fs.readFileSync("src/app/projects/[projectId]/page.tsx", "utf8");
  assert.match(projectPage, /costsVisible = pageMoneyVisible\(session\.role, await canSeeCosts\(session\.role\)\)/, "project page decides on the server (finance:view and the toggle)");
  assert.match(projectPage, /projectPageMoney\(project, costsVisible\)/);
  // cleanup: the money is not READ when costs are OFF (the query shape comes from one helper; the page must use it, decide BEFORE the query, and not select a rate itself)
  assert.ok(projectPage.indexOf("canSeeCosts(session.role)") < projectPage.indexOf("prisma.project.findUnique"), "project page: the cost decision comes BEFORE the project query");
  assert.match(projectPage, /omit: shape\.omit/);
  assert.match(projectPage, /select: shape\.rateLineSelect/);
  assert.doesNotMatch(projectPage.slice(projectPage.indexOf("prisma.project.findUnique"), projectPage.indexOf("// Hidden costs: the money fields")), /unitRate/, "project page: no rate is selected in the page's own query");
  assert.doesNotMatch(projectPage, /formatCurrency\(line\.unitRate\)|contractRate=\{primaryContractRate\}/, "project page never renders a raw rate");
  const rigPage = fs.readFileSync("src/app/rigs/[rigId]/page.tsx", "utf8");
  assert.match(rigPage, /hideFinancials = !rigFinancialsVisible\(role, await canSeeCosts\(role\)\)/, "rig page decides on the server");
  assert.match(rigPage, /select: rigPageDrillReportSelect\(hideFinancials\)/, "rig page: the report amounts are selected only when costs are visible");
  assert.doesNotMatch(rigPage.slice(rigPage.indexOf("prisma.drillReport.findMany"), rigPage.indexOf("prisma.drillReport.findMany") + 700), /billableAmount: true/, "rig page: no billableAmount in the page's own query");
  assert.match(rigPage, /estimatedTotalCost: hideFinancials \? 0/, "rig page: the requisition estimate is not carried when hidden");
  // the helper shapes: hidden = no money key anywhere, visible = the old shape
  const hiddenShape = projectPageQuery(false), visibleShape = projectPageQuery(true);
  assert.deepEqual(Object.keys(hiddenShape.omit ?? {}).sort(), ["contractDayRate", "contractLumpSumValue", "contractRatePerM"]);
  assert.equal(visibleShape.omit, undefined);
  assert.ok(!("unitRate" in hiddenShape.rateLineSelect) && (visibleShape.rateLineSelect as Record<string, unknown>).unitRate === true, "rate lines: unitRate selected only when visible");
  assert.deepEqual(Object.keys(rigPageDrillReportSelect(true)), ["totalMetersDrilled"]);
  assert.deepEqual(Object.keys(rigPageDrillReportSelect(false)).sort(), ["billableAmount", "date", "id", "projectId", "totalMetersDrilled"], "visible: the shape withStoredBillableAmounts needs");
  assert.ok(["effectiveFrom", "effectiveTo"].every((k) => k in hiddenShape.rateLineSelect), "rate lines keep their (non-money) effective dates with costs hidden, so rate history shows the line in force");
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    const fx = memberFixtures(base);
    await fx.company(B, "Cost B");
    const roles: UserRole[] = ["ADMIN", "MANAGER", "OFFICE", "STAFF", "MECHANIC", "FIELD"];
    const users = Object.fromEntries(await Promise.all(roles.map(async (r) => [r, await fx.member(COMPANY_A, `cost-${r.toLowerCase()}`, r)] as const))) as unknown as Record<UserRole, { id: string }>;
    const adminB = await fx.member(B, "cost-admin-b", "ADMIN");
    const managerB = await fx.member(B, "cost-manager-b", "MANAGER");
    const as = async (userId: string, path: string, handler: (r: never) => Promise<Response>, method = "GET", body?: unknown) => fx.json(handler(fx.req(path, await fx.token(userId), method, body) as never));
    const rev = (id: string) => as(id, "/api/revenue/summary", revenue.GET as never);
    const me = async (id: string) => (await as(id, "/api/auth/session", session.GET as never)).body!.user.costsVisible as boolean;
    const put = (id: string, body: unknown) => as(id, "/api/admin/cost-visibility", costRoute.PUT as never, "PUT", body);

    // ---- defaults ----
    for (const r of roles) {
      const res = await rev(users[r].id);
      assert.equal(res.status, canAccess(r, "finance:view") && DEFAULT_COST_VISIBILITY[r] ? 200 : 403, `${r} default on a money API`);
      assert.equal(await me(users[r].id), DEFAULT_COST_VISIBILITY[r], `${r} session costsVisible default`);
    }
    const list = await as(users.ADMIN.id, "/api/admin/cost-visibility", costRoute.GET as never);
    assert.deepEqual(list.body!.data.map((x: Json) => [x.role, x.visible, x.isDefault]), roles.map((r) => [r, DEFAULT_COST_VISIBILITY[r], true]));

    // ---- Admin only, reason required, known roles, stale value ----
    for (const r of ["MANAGER", "OFFICE", "FIELD"] as const) assert.equal((await put(users[r].id, { role: "MANAGER", value: false, expectedValue: true, reason: "not allowed" })).status, 403, `${r} cannot change it`);
    assert.equal((await as(users.MANAGER.id, "/api/admin/cost-visibility", costRoute.GET as never)).status, 403);
    assert.equal((await put(users.ADMIN.id, { role: "MANAGER", value: false, expectedValue: true, reason: "no" })).status, 400, "reason too short");
    assert.equal((await put(users.ADMIN.id, { role: "CLIENT", value: false, expectedValue: true, reason: "unknown role" })).status, 400);
    assert.equal((await put(users.ADMIN.id, { role: "MANAGER", value: false, expectedValue: false, reason: "stale view of the value" })).status, 409, "stale expected value");
    assert.equal(await base.costVisibilitySetting.count(), 0, "refused: nothing stored");

    // ---- hide Manager ----
    const auditsBefore = await base.auditLog.count({ where: { entityType: "cost_visibility" } });
    const hide = await put(users.ADMIN.id, { role: "MANAGER", value: false, expectedValue: true, reason: "Pilot: managers see progress only" });
    assert.deepEqual([hide.status, hide.body!.data.visible, hide.body!.data.version], [200, false, 1]);
    const audit = await base.auditLog.findFirstOrThrow({ where: { entityType: "cost_visibility", entityId: "MANAGER" }, orderBy: { createdAt: "desc" } });
    assert.deepEqual([audit.module, audit.action, audit.actorId, audit.companyId, JSON.parse(audit.beforeValueJson!), JSON.parse(audit.afterValueJson!).reason], ["admin_settings", "cost_visibility_changed", users.ADMIN.id, COMPANY_A, { role: "MANAGER", visible: true }, "Pilot: managers see progress only"]);
    assert.equal(await base.auditLog.count({ where: { entityType: "cost_visibility" } }), auditsBefore + 1);
    assert.equal((await rev(users.MANAGER.id)).status, 403, "Manager: money API denied");
    assert.match(JSON.stringify((await rev(users.MANAGER.id)).body), /costs are hidden/);
    assert.equal(await me(users.MANAGER.id), false);
    assert.equal((await rev(users.OFFICE.id)).status, 200, "Office unaffected");
    assert.equal((await rev(managerB.id)).status, 200, "company B's Manager unaffected");
    // audit log: Manager sees no cost figures (and not the Admin-only settings history); Admin does
    await base.auditLog.create({ data: { companyId: COMPANY_A, module: "drilling-replace", entityType: "drilling-summary", entityId: "cv-1", action: "replace", actorName: "T", beforeValueJson: JSON.stringify({ billable_amount: "4321.09" }) } });
    const mFeed = await as(users.MANAGER.id, "/api/audit-logs?entityType=drilling-summary", auditLogs.GET as never);
    assert.equal(mFeed.body!.data[0].beforeValue.billable_amount, "hidden");
    const oFeed = await as(users.OFFICE.id, "/api/audit-logs?entityType=drilling-summary", auditLogs.GET as never);
    assert.equal(oFeed.body!.data[0].beforeValue.billable_amount, "4321.09", "Office (ON) sees it");
    // re-saving the same value: no change, no audit entry
    const same = await put(users.ADMIN.id, { role: "MANAGER", value: false, expectedValue: false, reason: "same value again" });
    assert.deepEqual([same.status, same.body!.data.changed], [200, false]);
    assert.equal(await base.auditLog.count({ where: { entityType: "cost_visibility" } }), auditsBefore + 1);

    // ---- show Field: no grant ----
    assert.equal((await put(users.ADMIN.id, { role: "FIELD", value: true, expectedValue: false, reason: "Field leads see project money" })).status, 200);
    assert.equal((await rev(users.FIELD.id)).status, 403, "Field still has no finance:view");
    assert.equal(await me(users.FIELD.id), true);

    // ---- drilling report money follows the toggle ----
    const client = await base.client.create({ data: { companyId: COMPANY_A, name: "Cost Test Co" } });
    const project = await base.project.create({ data: { companyId: COMPANY_A, clientId: client.id, name: "Cost Pit", location: "L", startDate: new Date("2020-01-01"), contractRatePerM: 85 } });
    const rig = await base.rig.create({ data: { companyId: COMPANY_A, rigCode: "COST-RIG", model: "m", serialNumber: "cost-1" } });
    await base.drillReport.create({ data: { companyId: COMPANY_A, projectId: project.id, rigId: rig.id, clientId: client.id, date: new Date("2026-01-05"), holeNumber: "COST-H1", areaLocation: "North", fromMeter: 0, toMeter: 10, totalMetersDrilled: 10, workHours: 5, billableAmount: 777.77, approvalStatus: "APPROVED", submittedById: users.ADMIN.id } as never });
    const rAdmin = await as(users.ADMIN.id, "/api/drilling-reports", reports.GET as never);
    assert.equal(rAdmin.status, 200, JSON.stringify(rAdmin.body).slice(0, 300));
    assert.match(JSON.stringify(rAdmin.body), /"billableAmount":777\.77.*"contractRatePerM":85.*"billableActivity":777\.77/s, "Admin: stored billable amount, contract rate, stats (the list no longer recomputes 10 m x 85 over a stored 777.77)");
    const rManager = await as(users.MANAGER.id, "/api/drilling-reports", reports.GET as never);
    assert.equal(rManager.status, 200);
    assert.doesNotMatch(JSON.stringify(rManager.body), /850|"contractRatePerM":85|777\.77/, "Manager hidden: no billable amount, rate or stats money in drilling reports");
    assert.equal(rManager.body!.data[0].billableAmount, "hidden");
    assert.equal(rManager.body!.data[0].totalMetersDrilled, 10, "operational values stay");
    const rStaff = await as(users.STAFF.id, "/api/drilling-reports", reports.GET as never);
    assert.doesNotMatch(JSON.stringify(rStaff.body), /850|"contractRatePerM":85|777\.77/, "Staff (default OFF) too");

    // ---- hide Admin: no lock-out ----
    assert.equal((await put(users.ADMIN.id, { role: "ADMIN", value: false, expectedValue: true, reason: "Test: hide from Admins" })).status, 200);
    assert.equal((await rev(users.ADMIN.id)).status, 403, "Admin: money API denied");
    assert.equal(await me(users.ADMIN.id), false);
    // ---- every money route group follows the toggle for a forced-OFF Admin (dec4 fix: requireAnyApiPermission used to skip it) ----
    const rigLive = await base.rig.create({ data: { companyId: COMPANY_A, rigCode: "COST-RIG2", model: "m", serialNumber: "cost-2", status: "ACTIVE" } as never });
    const pRoute = await base.project.create({ data: { companyId: COMPANY_A, clientId: client.id, name: "Route Pit", location: "L", startDate: new Date("2020-01-01"), status: "ACTIVE", assignedRigId: rigLive.id, contractRatePerM: 7351 } as never });
    await base.projectBillingRateItem.create({ data: { companyId: COMPANY_A, projectId: pRoute.id, itemCode: "METER_DRILLED", label: "Metres", unit: "m", unitRate: 8731 } });
    await base.projectChangeOrder.create({ data: { companyId: COMPANY_A, projectId: pRoute.id, description: "CO", addedValue: 6613 } });
    const inv = await base.projectInvoice.create({ data: { companyId: COMPANY_A, projectId: pRoute.id, invoiceNumber: "COST-INV-1", issueDate: new Date("2026-01-01"), amount: 9917 } });
    await base.projectInvoicePayment.create({ data: { companyId: COMPANY_A, invoiceId: inv.id, paymentDate: new Date("2026-01-02"), amount: 4409 } });
    const draft = await base.drillReport.create({ data: { companyId: COMPANY_A, projectId: pRoute.id, rigId: rigLive.id, clientId: client.id, date: new Date("2026-02-05"), holeNumber: "COST-H2", areaLocation: "North", fromMeter: 0, toMeter: 10, totalMetersDrilled: 10, workHours: 5, billableAmount: 5521.37, approvalStatus: "DRAFT", submittedById: users.ADMIN.id } as never });
    const money = /7351|8731|6613|9917|4409|5521\.37/;
    const A = users.ADMIN.id;
    const pid = fx.params({ projectId: pRoute.id });
    const call = async (path: string, h: (r: never, c: never) => Promise<Response>, ctx: unknown, method = "GET", body?: unknown, who = A) => fx.json(h(fx.req(path, await fx.token(who), method, body) as never, ctx as never));
    const projList = await as(A, "/api/projects", projectsApi.GET as never);
    assert.equal(projList.status, 200);
    assert.doesNotMatch(JSON.stringify(projList.body), money, "GET /api/projects: no rates or contract values");
    const proj = projList.body!.data.find((x: Json) => x.id === pRoute.id);
    assert.deepEqual([proj.contractRatePerM, proj.billingRateItems[0].unitRate, proj.name], ["hidden", "hidden", "Route Pit"], "operational fields stay");
    for (const [name, res] of [
      ["commercials", await call(`/api/projects/${pRoute.id}/commercials`, commercials.GET as never, pid)],
      ["change orders", await call(`/api/projects/${pRoute.id}/commercials/change-orders`, changeOrders.GET as never, pid)],
      ["invoices", await call(`/api/projects/${pRoute.id}/invoices`, invoices.GET as never, pid)],
      ["payments", await call(`/api/projects/${pRoute.id}/invoices/${inv.id}/payments`, payments.GET as never, fx.params({ projectId: pRoute.id, invoiceId: inv.id }))],
      ["invoice create", await call(`/api/projects/${pRoute.id}/invoices`, invoices.POST as never, pid, "POST", { invoiceNumber: "COST-INV-2", issueDate: "2026-01-03", amount: 10 })],
      ["change order create", await call(`/api/projects/${pRoute.id}/commercials/change-orders`, changeOrders.POST as never, pid, "POST", { description: "x", addedValue: 10 })],
      ["inventory expenses", await as(A, "/api/inventory/expenses", invExpenses.GET as never)]
    ] as const) {
      assert.equal(res.status, 403, `${name}: denied for an Admin whose costs are OFF`);
      assert.match(JSON.stringify(res.body), /costs are hidden/, name);
    }
    assert.equal(await base.projectInvoice.count({ where: { projectId: pRoute.id } }), 1, "the denied invoice create wrote nothing");
    // ---- expenses:manual is capture (product call): own rows yes, others' rows and totals no, edits only while pending ----
    const exp = (who: string, status: string, amount: number) => base.expense.create({ data: { companyId: COMPANY_A, date: new Date("2026-02-01"), amount, category: "Fuel", entrySource: "MANUAL", enteredByUserId: who, approvalStatus: status } as never });
    const ownPending = await exp(A, "SUBMITTED", 1201.5);
    const ownRejected = await exp(A, "REJECTED", 1302.5);
    const others = await exp(users.OFFICE.id, "SUBMITTED", 3803.5);
    const eid = (id: string) => fx.params({ expenseId: id });
    const myList = await as(A, "/api/expenses", expensesApi.GET as never);
    assert.equal(myList.status, 200, JSON.stringify(myList.body).slice(0, 200));
    assert.deepEqual(myList.body!.data.map((x: Json) => x.id).sort(), [ownPending.id, ownRejected.id].sort(), "costs OFF: only my own rows");
    assert.equal(myList.body!.data.find((x: Json) => x.id === ownPending.id).amount, 1201.5, "my own amount is shown");
    assert.doesNotMatch(JSON.stringify(myList.body), /3803/, "another person's amount never appears");
    assert.equal(myList.body!.meta.totalExpenses, "hidden", "totals hidden");
    assert.deepEqual([myList.body!.meta.counts.totalCount, myList.body!.meta.counts.total], [2, undefined], "costs OFF: the record COUNT is renamed totalCount, so it is not mistaken for money and stays a number (the old counts.total came back as \"hidden\")");
    // pages, costs OFF: the project query is run with the page's real shape and carries no money at all (the DB returns no contract field and no rate)
    const hiddenProject = await base.project.findUniqueOrThrow({ where: { id: pRoute.id }, omit: projectPageQuery(false).omit, include: { billingRateItems: { where: { isActive: true }, select: projectPageQuery(false).rateLineSelect } } });
    assert.ok(!("contractRatePerM" in hiddenProject) && !("contractDayRate" in hiddenProject) && !("contractLumpSumValue" in hiddenProject), "hidden: the project row carries no contract money");
    assert.ok(hiddenProject.billingRateItems.length > 0 && hiddenProject.billingRateItems.every((l) => !("unitRate" in l)), "hidden: the rate lines carry no rate");
    assert.doesNotMatch(JSON.stringify(hiddenProject), /8731/, "hidden: the rate never reaches the page");
    const visibleProject = await base.project.findUniqueOrThrow({ where: { id: pRoute.id }, omit: projectPageQuery(true).omit, include: { billingRateItems: { where: { isActive: true }, select: projectPageQuery(true).rateLineSelect } } });
    assert.equal(visibleProject.billingRateItems[0].unitRate, 8731, "visible: unchanged");
    assert.ok("contractRatePerM" in visibleProject);
    assert.equal((await call(`/api/expenses/${others.id}`, expenseById.GET as never, eid(others.id))).status, 404, "someone else's row: not found");
    assert.equal((await call(`/api/expenses/${ownPending.id}`, expenseById.GET as never, eid(ownPending.id))).status, 200, "my row: shown");
    const edit = { date: "2026-02-02", amount: 1250, category: "Fuel" };
    assert.equal((await call(`/api/expenses/${others.id}`, expenseById.PUT as never, eid(others.id), "PUT", edit)).status, 404, "cannot edit someone else's row");
    assert.equal((await base.expense.findUniqueOrThrow({ where: { id: others.id } })).amount, 3803.5);
    const editRejected = await call(`/api/expenses/${ownRejected.id}`, expenseById.PUT as never, eid(ownRejected.id), "PUT", edit);
    assert.deepEqual([editRejected.status, (await base.expense.findUniqueOrThrow({ where: { id: ownRejected.id } })).amount], [409, 1302.5], "my row but not pending: locked");
    const editPending = await call(`/api/expenses/${ownPending.id}`, expenseById.PUT as never, eid(ownPending.id), "PUT", edit);
    assert.equal(editPending.status, 200, JSON.stringify(editPending.body).slice(0, 200));
    assert.equal((await base.expense.findUniqueOrThrow({ where: { id: ownPending.id } })).amount, 1250, "my pending row: edited");
    const created = await as(A, "/api/expenses", expensesApi.POST as never, "POST", { date: "2026-02-03", amount: 77, category: "Fuel", mode: "submit" });
    assert.ok([200, 201].includes(created.status), `costs OFF can still submit a manual expense: ${JSON.stringify(created.body).slice(0, 200)}`);
    assert.equal((await as(A, "/api/expenses/analytics", expenseAnalytics.GET as never)).status, 403, "expense analytics (totals) hidden");
    const stat = await call(`/api/drilling-reports/${draft.id}/status`, reportStatus.POST as never, fx.params({ reportId: draft.id }), "POST", { action: "submit" });
    assert.equal(stat.status, 200, JSON.stringify(stat.body).slice(0, 300));
    assert.doesNotMatch(JSON.stringify(stat.body), money, "drill report status echo: no billable amount");
    const reportBody = { date: "2026-03-01", projectId: pRoute.id, rigId: rigLive.id, holeNumber: "COST-H3", areaLocation: "North", fromMeter: 0, toMeter: 10, totalMetersDrilled: 10, workHours: 5, shift: "DAY" };
    const posted = await call("/api/drilling-reports", reports.POST as never, {}, "POST", reportBody);
    assert.equal(posted.status, 201, JSON.stringify(posted.body).slice(0, 300));
    assert.equal(posted.body!.calculatedBillableAmount, "hidden", "drill report POST echo");
    assert.doesNotMatch(JSON.stringify(posted.body), /"billableAmount":\d/, "no billable number anywhere in the POST echo");
    const patched = await call(`/api/drilling-reports/${draft.id}`, reportById.PATCH as never, fx.params({ reportId: draft.id }), "PATCH", { ...reportBody, date: "2026-02-05", holeNumber: "COST-H2", expectedUpdatedAt: undefined });
    assert.equal(patched.status, 200, JSON.stringify(patched.body).slice(0, 300));
    assert.doesNotMatch(JSON.stringify(patched.body), /"billableAmount":\d/, "drill report PATCH echo");
    const off = await call("/api/offline-drilling", offlineApi.GET as never, {});
    assert.equal(off.status, 200, JSON.stringify(off.body).slice(0, 300));
    assert.doesNotMatch(JSON.stringify(off.body), money, "offline drilling setup carries no rates");
    const sr = await as(A, "/api/summary-report", summaryReport.GET as never);
    assert.equal(sr.status, 200);
    assert.deepEqual([sr.body!.totals.totalRevenue, sr.body!.totals.totalExpenses, sr.body!.totals.grossProfit], ["hidden", "hidden", "hidden"], "summary report totals");
    assert.doesNotMatch(JSON.stringify(sr.body), /"revenue":\d|"expenses":\d|"profit":\d/, "summary report: no revenue/expense/profit numbers");
    // Scout F-CT4: walk EVERY numeric leaf of the dashboard. Money in this fixture always has cents; operational numbers (counts, metres) are whole.
    await base.drillReport.create({ data: { companyId: COMPANY_A, projectId: pRoute.id, rigId: rigLive.id, clientId: client.id, date: new Date("2026-02-06"), holeNumber: "COST-H4", areaLocation: "North", fromMeter: 0, toMeter: 10, totalMetersDrilled: 10, workHours: 5, billableAmount: 4321.09, approvalStatus: "APPROVED", submittedById: users.ADMIN.id } as never });
    await base.expense.create({ data: { companyId: COMPANY_A, date: new Date("2026-02-06"), amount: 5555.55, category: "Fuel", entrySource: "MANUAL", projectId: pRoute.id, rigId: rigLive.id, clientId: client.id, enteredByUserId: users.OFFICE.id, approvalStatus: "APPROVED", approvedById: users.ADMIN.id, approvedAt: new Date("2026-02-06") } as never });
    const leaves = (v: unknown, path = ""): Array<[string, number]> => Array.isArray(v) ? v.flatMap((x, i) => leaves(x, `${path}[${i}]`))
      : v && typeof v === "object" ? Object.entries(v).flatMap(([k, x]) => leaves(x, `${path}.${k}`)) : typeof v === "number" ? [[path, v]] : [];
    const moneyLeaves = (body: unknown) => leaves(body).filter(([, n]) => !Number.isInteger(n));
    const dashOn = await as(users.OFFICE.id, "/api/dashboard/summary", dashboard.GET as never);
    assert.equal(dashOn.status, 200);
    assert.ok(moneyLeaves(dashOn.body).length > 5, "sanity: with costs ON the walker does find the money");
    const dash = await as(A, "/api/dashboard/summary", dashboard.GET as never);
    assert.equal(dash.status, 200, JSON.stringify(dash.body).slice(0, 200));
    assert.deepEqual(moneyLeaves(dash.body), [], "dashboard with costs OFF: no money in any numeric leaf");
    assert.doesNotMatch(JSON.stringify(dash.body), /4321|5555|7351|Profit|recognizedSpend|categoryTotals|profitForecast|contractRate|"hidden"/, "money blocks are dropped on the server, not masked");
    assert.equal(dash.body!.snapshot.totalRigs >= 1, true, "operational numbers stay");
    // Scout F-CT5: the client must not treat the omitted snapshot money as $0 / 0.0%.
    const tilesOff = dashboardFinancialKpiValues(true, normalizeDashboardSummaryPayload(dash.body as never));
    assert.deepEqual([tilesOff.hidden, tilesOff.revenue, tilesOff.expenses, tilesOff.profit, tilesOff.margin], [true, "Hidden", "Hidden", "Hidden", "Hidden"], "dashboard tiles with costs OFF");
    // the same calls work for an Admin whose costs are ON (company B's Admin has no data here, so check the projects list and invoices only)
    assert.equal((await as(adminB.id, "/api/projects", projectsApi.GET as never)).status, 200);
    assert.equal((await as(users.ADMIN.id, "/api/admin/cost-visibility", costRoute.GET as never)).status, 200, "the setting stays reachable");
    assert.equal((await rev(adminB.id)).status, 200, "company B's Admin unaffected");
    const back = await put(users.ADMIN.id, { role: "ADMIN", value: true, expectedValue: false, reason: "Test: Admins see costs again" });
    assert.deepEqual([back.status, back.body!.data.version], [200, 2]);
    assert.equal((await rev(users.ADMIN.id)).status, 200, "Admin can turn costs back on");
    // concurrency: two Admins flip the same switch from the same view: one wins, one 409
    const admin2 = await fx.member(COMPANY_A, "cost-admin-2", "ADMIN");
    const [c1, c2] = await Promise.all([
      put(users.ADMIN.id, { role: "OFFICE", value: false, expectedValue: true, reason: "race one of two" }),
      put(admin2.id, { role: "OFFICE", value: false, expectedValue: true, reason: "race two of two" })
    ]);
    assert.deepEqual([c1.status, c2.status].sort(), [200, 409], `${c1.status} ${c2.status}`);
    assert.equal(await base.auditLog.count({ where: { entityType: "cost_visibility", entityId: "OFFICE" } }), 1);
    assert.equal(await base.costVisibilitySetting.count({ where: { companyId: B } }), 0, "company B untouched");
    console.log("cost visibility passed: defaults per role; Admin-only, reasoned, audited, versioned, 409 on stale/race; hiding denies money APIs, redacts audit log and drilling report money, session tells screens; showing never grants; Admin can hide and restore Admin; company B independent");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
