// GF-5 / Bore P0-1 + Sentinel H4 + owner decision A6, updated to Jason's 11:54 rule (2 Dec 2026):
// pay privacy is anonymity. Office may see pay amounts and totals with no name attached, including
// the one-person case; names, rates and per-entry labour rows stay hidden (labor entries, finance
// summaries, the activity log). Admin/Manager keep everything; no other role gains anything.
import assert from "node:assert/strict";
import { openGf5TestDb } from "./lib/gf5-route-test-harness";
import { applyPayVisibility, redactAuditValueForViewer } from "../src/lib/pay-visibility";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

const PERSON = "GF5 Synthetic Person Zulu";
const RATE = 17.25;

async function main() {
  const h = await openGf5TestDb();
  const { prisma, user, request, call, params, baseFixtures } = h;
  const labor = await import("../src/app/api/projects/[projectId]/labor-entries/route");
  const laborEntry = await import("../src/app/api/projects/[projectId]/labor-entries/[entryId]/route");
  const operatingCosts = await import("../src/app/api/projects/[projectId]/operating-costs/route");
  const expenses = await import("../src/app/api/expenses/route");
  const expenseDetail = await import("../src/app/api/expenses/[expenseId]/route");
  const spendingSummary = await import("../src/app/api/spending/summary/route");
  const spendingCategory = await import("../src/app/api/spending/expenses/route");
  const profit = await import("../src/app/api/profit/summary/route");
  const costTracking = await import("../src/app/api/cost-tracking/summary/route");
  const summaryReport = await import("../src/app/api/summary-report/route");
  const dashboard = await import("../src/app/api/dashboard/summary/route");
  const budgets = await import("../src/app/api/budgets/summary/route");
  const forecasting = await import("../src/app/api/forecasting/route");
  const analytics = await import("../src/app/api/expenses/analytics/route");
  const auditLogs = await import("../src/app/api/audit-logs/route");
  try {
    // Pure helper checks. One-person labour: the nameless Labor line and totals are real numbers.
    assert.deepEqual(applyPayVisibility({ rows: [{ category: "Labor", total: 5 }, { category: "Fuel", total: 2 }], salaries: 5 }, "OFFICE", { personCount: 1 }),
      { rows: [{ category: "Labor", total: 5 }, { category: "Fuel", total: 2 }], salaries: 5 });
    assert.deepEqual(applyPayVisibility({ rows: [{ category: "Labor", total: 5 }] }, "MANAGER"), { rows: [{ category: "Labor", total: 5 }] });
    assert.deepEqual(
      applyPayVisibility({
        totals: { expenses: 1309.56, profit: -1309.56, income: 0 },
        expenseByCategory: [{ category: "Labor", total: 1234.56, percentOfExpenses: 94.27 }, { category: "Camp Food", total: 75, percentOfExpenses: 5.73 }],
        categoryTotals: { foodMeetings: 75, miscellaneous: 1234.56, fuel: 0 },
        expenseTrend: [{ label: "Jan 01", amount: 1234.56 }, { label: "Jan 02", amount: 1309.56 }]
      }, "OFFICE", { personCount: 1 }),
      {
        totals: { expenses: 1309.56, profit: -1309.56, income: 0 },
        expenseByCategory: [{ category: "Labor", total: 1234.56, percentOfExpenses: 94.27 }, { category: "Camp Food", total: 75, percentOfExpenses: 5.73 }],
        categoryTotals: { foodMeetings: 75, miscellaneous: 0, fuel: 0, labor: 1234.56 },
        expenseTrend: [{ label: "Jan 01", amount: 1234.56 }, { label: "Jan 02", amount: 1309.56 }]
      }
    );
    // Multi-person labour: the Labor total is a real number.
    assert.deepEqual(
      applyPayVisibility({
        totals: { expenses: 2075, profit: -2075 },
        expenseByCategory: [{ category: "Labor", total: 2000 }, { category: "Camp Food", total: 75 }]
      }, "OFFICE", { personCount: 2 }),
      {
        totals: { expenses: 2075, profit: -2075 },
        expenseByCategory: [{ category: "Labor", total: 2000 }, { category: "Camp Food", total: 75 }]
      }
    );
    for (const { drillerPay, helperPay, expenses, labor } of [
      // No 5% share threshold any more: every split shows the real total.
      { drillerPay: 1234.56, helperPay: 0.01, expenses: 1234.57, labor: 1234.57 },
      { drillerPay: 95, helperPay: 5, expenses: 100, labor: 100 },
      { drillerPay: 95, helperPay: 4.99, expenses: 99.99, labor: 99.99 },
      { drillerPay: 1234.56, helperPay: 0, expenses: 1234.56, labor: 1234.56 }
    ]) {
      assert.deepEqual(
        applyPayVisibility({ totals: { expenses }, expenseByCategory: [{ category: "Labor", total: expenses }] }, "OFFICE", {
          contributions: [{ personKey: "driller", amount: drillerPay }, { personKey: "helper", amount: helperPay }]
        }),
        { totals: { expenses }, expenseByCategory: [{ category: "Labor", total: labor }] }
      );
    }
    assert.deepEqual(redactAuditValueForViewer({ entityType: "project_labor_entry" }, { hourlyRate: 3, personLabel: "x", workDate: "d" }, "OFFICE"),
      { hourlyRate: "hidden", personLabel: "hidden", workDate: "d" });

    const [admin, manager, office, field, staff, mechanic, driller, helper] = await Promise.all([
      user("ADMIN"), user("MANAGER"), user("OFFICE"), user("FIELD"), user("STAFF"), user("MECHANIC"), user("FIELD", "driller"), user("FIELD", "helper")
    ]);
    const { project } = await baseFixtures();
    const ctx = params({ projectId: project.id });
    const laborPath = `/api/projects/${project.id}/labor-entries`;
    const laborBody = { workDate: "2025-01-05", hoursWorked: 8, hourlyRate: RATE, personLabel: PERSON, crewRole: "Driller" };

    // Labor entries: only Admin/Manager read or write named pay.
    for (const actor of [office, field, staff, mechanic]) {
      await call(labor.GET(await request(laborPath, actor), ctx), 403, `${actor.role} GET labor entries`);
      await call(labor.POST(await request(laborPath, actor, laborBody), ctx), 403, `${actor.role} POST labor entries`);
    }
    const created = await call(labor.POST(await request(laborPath, manager, laborBody), ctx), 201, "manager POST labor entry");
    const listed = await call(labor.GET(await request(laborPath, admin), ctx), 200, "admin GET labor entries");
    assert.equal(listed.data[0].personLabel, PERSON);
    const entryCtx = params({ projectId: project.id, entryId: created.data.id });
    await call(laborEntry.DELETE(await request(`${laborPath}/${created.data.id}`, office, { reason: "x" }, "DELETE"), entryCtx), 403, "office DELETE labor entry");
    assert.equal(await prisma.projectLaborEntry.count(), 1);

    // Operating costs stay finance-edit only.
    const opPath = `/api/projects/${project.id}/operating-costs`;
    for (const actor of [office, field, staff, mechanic]) {
      await call(operatingCosts.GET(await request(opPath, actor), ctx), 403, `${actor.role} GET operating costs`);
      await call(operatingCosts.POST(await request(opPath, actor, { action: "generate" }), ctx), 403, `${actor.role} POST operating costs`);
    }

    // Post a one-person crew pay (the real path) plus one non-pay cost.
    const op = async (body: object, status = 200) => call(operatingCosts.POST(await request(opPath, manager, body), ctx), status, "operating cost " + JSON.stringify(body).slice(0, 60));
    await op({ action: "create", kind: "CREW_PAY", cadence: "MONTHLY", startsOn: "2025-01-01", endsOn: "2025-01-31", crewJob: "Driller", employeeId: driller.id, amount: "1234.56" });
    await op({ action: "create", kind: "FOOD", cadence: "ONCE", startsOn: "2025-01-02", amount: "75", label: "Crew meals" });
    await op({ action: "generate" });
    const drafts = await prisma.projectOperatingCostDraft.findMany({ include: { plan: true } });
    const crewDraft = drafts.find((row) => row.plan.kind === "CREW_PAY")!;
    const foodDraft = drafts.find((row) => row.plan.kind === "FOOD")!;
    const confirmedPay = await op({ action: "confirm", kind: "CREW_PAY", costDate: "2025-01-01", draftIds: [crewDraft.id], expectedCents: 123456 });
    await op({ action: "confirm", kind: "FOOD", costDate: "2025-01-02", draftIds: [foodDraft.id], expectedCents: 7500 });
    const payExpenseId: string = confirmedPay.expenseId;
    assert.ok(payExpenseId);

    const q = `projectId=${project.id}&from=2025-01-01&to=2025-01-31`;
    const feeds: Array<[string, (r: never) => Promise<Response>]> = [
      [`/api/expenses?${q}`, expenses.GET as never],
      [`/api/expenses/analytics?${q}`, analytics.GET as never],
      [`/api/spending/summary?${q}`, spendingSummary.GET as never],
      [`/api/profit/summary?${q}`, profit.GET as never],
      [`/api/cost-tracking/summary?${q}`, costTracking.GET as never],
      [`/api/summary-report?${q}`, summaryReport.GET as never],
      [`/api/dashboard/summary?${q}`, dashboard.GET as never],
      [`/api/budgets/summary?${q}`, budgets.GET as never],
      [`/api/forecasting?${q}`, forecasting.GET as never],
      [`/api/audit-logs`, auditLogs.GET as never]
    ];
    const individualPay = /GF5 Synthetic Person Zulu|17\.25|"hourlyRate"|"personLabel"/;
    let managerSawPay = 0;
    const leaks: string[] = [];
    for (const [path, handler] of feeds) {
      const officeBody = await call(handler((await request(path, office)) as never), 200, "office " + path);
      const officeText = JSON.stringify(officeBody);
      const leak = officeText.search(individualPay);
      if (leak !== -1) leaks.push(`${path.split("?")[0]}: ...${officeText.slice(Math.max(0, leak - 160), leak + 40)}`);
      const managerBody = await call(handler((await request(path, manager)) as never), 200, "manager " + path);
      if (individualPay.test(JSON.stringify(managerBody)) || /1234\.56/.test(JSON.stringify(managerBody))) managerSawPay += 1;
    }
    assert.equal(leaks.length, 0, "Office-visible individual pay:\n" + leaks.join("\n"));
    assert.ok(managerSawPay >= 3, "Manager keeps the authorised pay detail");

    // One-person labour (11:54 rule): Expenses/Profit and the nameless Labor line are all real.
    const officeSummary = await call(spendingSummary.GET(await request(`/api/spending/summary?${q}`, office)), 200, "office summary");
    assert.equal(officeSummary.totals.expenses, 1309.56);
    assert.equal(officeSummary.totals.netCashFlow, -1309.56);
    assert.equal(officeSummary.totals.income, 0);
    const officeCategories = Object.fromEntries(officeSummary.expenseByCategory.map((row: { category: string; total: unknown }) => [row.category, row.total]));
    assert.equal(officeCategories["Camp Food"], 75);
    assert.equal(officeCategories.Labor, 1234.56);
    assert.doesNotMatch(JSON.stringify(officeSummary), individualPay);
    const managerSummary = await call(spendingSummary.GET(await request(`/api/spending/summary?${q}`, manager)), 200, "manager summary");
    assert.equal(managerSummary.totals.expenses, 1309.56);
    assert.equal(managerSummary.expenseByCategory.find((row: { category: string; total: number }) => row.category === "Labor").total, 1234.56);

    // A nominal second payment: Office still sees the real Labor total, no names.
    await op({ action: "reverse", id: payExpenseId, reason: "Add second crew member" });
    await op({ action: "create", kind: "CREW_PAY", cadence: "MONTHLY", startsOn: "2025-01-01", endsOn: "2025-01-31", crewJob: "Assistant", employeeId: helper.id, amount: "0.01" });
    await op({ action: "generate" });
    const openCrewDrafts = (await prisma.projectOperatingCostDraft.findMany({ include: { plan: true } })).filter((row) => row.plan.kind === "CREW_PAY" && row.status === "DRAFT");
    assert.equal(openCrewDrafts.length, 2, "two crew-pay drafts to confirm together");
    const confirmCrew = (expectedCents: number) => op({
      action: "confirm", kind: "CREW_PAY", costDate: "2025-01-01", draftIds: openCrewDrafts.map((row) => row.id), expectedCents
    });
    const pennyPosting = await confirmCrew(123457);
    const assertCrewSummary = async (actor: typeof office, expenses: number, labor: number | "hidden", scenario: string) => {
      const summary = await call(spendingSummary.GET(await request(`/api/spending/summary?${q}`, actor)), 200, `${actor.role} ${scenario} summary`);
      assert.equal(summary.totals.expenses, expenses);
      assert.equal(summary.expenseByCategory.find((row: { category: string }) => row.category === "Labor")?.total, labor);
      if (actor.role === "OFFICE") assert.doesNotMatch(JSON.stringify(summary), individualPay);
    };
    await assertCrewSummary(office, 1309.57, 1234.57, "one-cent second payment");
    await assertCrewSummary(manager, 1309.57, 1234.57, "one-cent second payment");

    const repostCrew = async (expenseId: string, drillerCents: number, helperCents: number) => {
      await op({ action: "reverse", id: expenseId, reason: "Change crew pay amounts" });
      for (const draft of openCrewDrafts) {
        const amountCents = draft.id === crewDraft.id ? drillerCents : helperCents;
        await prisma.projectOperatingCostDraft.update({ where: { id: draft.id }, data: { amountCents } });
        await prisma.projectOperatingCostPlan.update({ where: { id: draft.plan.id }, data: { amountCents } });
      }
      return confirmCrew(drillerCents + helperCents);
    };
    const thresholdPosting = await repostCrew(pennyPosting.expenseId, 9500, 500);
    await assertCrewSummary(office, 175, 100, "exactly 5% second payment");
    await assertCrewSummary(manager, 175, 100, "exactly 5% second payment");

    await repostCrew(thresholdPosting.expenseId, 123456, 80000);
    const officeMulti = await call(spendingSummary.GET(await request(`/api/spending/summary?${q}`, office)), 200, "office multi-person summary");
    assert.equal(officeMulti.totals.expenses, 2109.56);
    const multiCategories = Object.fromEntries(officeMulti.expenseByCategory.map((row: { category: string; total: unknown }) => [row.category, row.total]));
    assert.equal(multiCategories["Camp Food"], 75);
    assert.equal(multiCategories.Labor, 2034.56);
    assert.doesNotMatch(JSON.stringify(officeMulti), individualPay);
    const officeProfit = await call(profit.GET(await request(`/api/profit/summary?${q}`, office)), 200, "office multi-person profit");
    assert.equal(officeProfit.totals.totalExpenses, 2109.56);
    assert.doesNotMatch(JSON.stringify(officeProfit), individualPay);

    // A single labour expense (it can carry a name) stays Admin/Manager only; the nameless
    // project Labor total is open to Office, and still closed to roles without finance:view.
    await call(expenseDetail.GET(await request(`/api/expenses/${payExpenseId}`, office), params({ expenseId: payExpenseId })), 404, "office pay expense detail");
    await call(expenseDetail.GET(await request(`/api/expenses/${payExpenseId}`, manager), params({ expenseId: payExpenseId })), 200, "manager pay expense detail");
    const officeLabor = await call(spendingCategory.GET(await request(`/api/spending/expenses?category=Labor&${q}`, office)), 200, "office labor total");
    assert.equal(officeLabor.summary.totalCost, 2034.56);
    assert.deepEqual(officeLabor.rows, []);
    assert.doesNotMatch(JSON.stringify(officeLabor), individualPay);
    for (const actor of [field, staff, mechanic]) {
      await call(spendingCategory.GET(await request(`/api/spending/expenses?category=Labor&${q}`, actor)), 403, `${actor.role} labor total`);
    }
    await call(spendingCategory.GET(await request(`/api/spending/expenses?category=Labor&${q}`, manager)), 200, "manager labor total");
    console.log("GF-5 pay privacy passed (11:54 rule): Office sees real Expenses/Profit and the nameless Labor total, one-person case included. Names, rates and labour entries stay private; Field/Staff/Mechanic gain nothing; Manager/Admin keep the full figures.");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
