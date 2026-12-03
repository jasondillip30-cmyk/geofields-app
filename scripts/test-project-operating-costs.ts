import assert from "node:assert/strict";
import { NextRequest } from "next/server";

import { GET as spendingSummary } from "../src/app/api/spending/summary/route";
import { GET as spendingCategory } from "../src/app/api/spending/expenses/route";
import { GET, POST } from "../src/app/api/projects/[projectId]/operating-costs/route";
import { POST as expenseStatus } from "../src/app/api/expenses/[expenseId]/status/route";
import { signSessionToken } from "../src/lib/auth/session";
import type { AuthSession } from "../src/lib/auth/session-types";
import { nextOperatingCostDate, parseOperatingCostCents, PROJECT_OPERATING_COST_SOURCE } from "../src/lib/project-operating-cost-policy";
import { unscopedPrisma } from "../src/lib/db/unscoped";
import { prisma } from "../src/lib/prisma";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

async function main() {
  const url = new URL(process.env.DATABASE_URL || "http://invalid");
  assert.equal(process.env.GEOFIELDS_OPERATING_COST_TEST, "1");
  assert.equal(url.protocol, "postgresql:");
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.port, "55442");
  assert.equal(url.pathname, "/geofields_operating_costs_test");
  assert.equal(url.search, "");
  const [db] = await unscopedPrisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
  assert.equal(db.name, "geofields_operating_costs_test");
  assert.equal(await prisma.user.count(), 0, "Start with an empty disposable database.");
  assert.equal(await prisma.project.count(), 0, "Start with an empty disposable database.");
  assert.equal(await prisma.expense.count(), 0, "Start with an empty disposable database.");
  assert.equal(parseOperatingCostCents("0.10"), 10);
  assert.equal(parseOperatingCostCents("1.001"), null);
  const feb = nextOperatingCostDate(new Date("2025-01-31"), "MONTHLY", 31)!;
  assert.equal(feb.toISOString().slice(0, 10), "2025-02-28");
  assert.equal(nextOperatingCostDate(feb, "MONTHLY", 31)?.toISOString().slice(0, 10), "2025-03-31");

  async function user(email: string, role: AuthSession["role"], isActive = true) {
    return prisma.user.create({ data: { email, fullName: email.split("@")[0], passwordHash: "synthetic-not-a-login", role, isActive } });
  }
  const manager = await user("QA Manager@example.invalid", "MANAGER");
  const admin = await user("QA Admin@example.invalid", "ADMIN");
  const office = await user("QA Office@example.invalid", "OFFICE");
  const inactive = await user("Inactive Admin@example.invalid", "ADMIN", false);
  const driller = await user("Private Driller@example.invalid", "FIELD");
  const helper = await user("Private Helper@example.invalid", "FIELD");
  const client = await prisma.client.create({ data: { name: "Operating Cost Test Client" } });
  const project = await prisma.project.create({ data: {
    clientId: client.id, name: "Operating Cost Test Project", location: "Test Site", startDate: new Date("2025-01-01")
  } });
  const context = { params: Promise.resolve({ projectId: project.id }) };

  async function request(path: string, actor = manager, body?: object) {
    const jwt = await signSessionToken({ userId: actor.id, name: actor.fullName, role: actor.role, email: actor.email, companyId: actor.companyId, sv: actor.sessionVersion });
    return new NextRequest("http://localhost" + path, {
      method: body ? "POST" : "GET",
      headers: { cookie: "gf_session=" + jwt, "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
  }
  const endpoint = "/api/projects/" + project.id + "/operating-costs";
  async function action(body: object, expected = 200) {
    const response = await POST(await request(endpoint, manager, body), context);
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }
  async function assertTotals(expenses: number | "hidden", actor = office) {
    const response = await spendingSummary(await request("/api/spending/summary?projectId=" + project.id + "&from=2025-01-01&to=2025-01-31", actor));
    const result = await response.json();
    assert.equal(response.status, 200, JSON.stringify(result));
    assert.equal(result.totals.expenses, expenses);
    assert.equal(result.totals.netCashFlow, expenses === "hidden" ? "hidden" : -expenses || 0);
    assert.doesNotMatch(JSON.stringify(result), /Private Driller|Private Helper|private correction/i);
    return result;
  }

  for (const actor of [office, inactive, driller]) {
    assert.equal((await GET(await request(endpoint, actor), context)).status, 403);
    assert.equal((await POST(await request(endpoint, actor, { action: "generate" }), context)).status, 403);
  }
  const crew = { action: "create", kind: "CREW_PAY", cadence: "MONTHLY", startsOn: "2025-01-01", endsOn: "2025-01-31", crewJob: "Driller" };
  const crewInput = { ...crew, employeeId: driller.id, amount: "1200.00" };
  assert.match((await action({ ...crewInput, amount: "1.001" }, 400)).message, /positive amount/);
  assert.match((await action({ ...crewInput, startsOn: "2025-01" }, 400)).message, /valid first pay month/);
  assert.match((await action({ ...crewInput, endsOn: "2025-02-30" }, 400)).message, /valid stop date/);
  assert.match((await action({ ...crewInput, endsOn: "2024-12-31" }, 400)).message, /stop date cannot be before/);
  const february = { ...crewInput, startsOn: "2025-02-01", endsOn: "2025-02-28" };
  await prisma.project.update({ where: { id: project.id }, data: { endDate: new Date("2025-01-31") } });
  assert.match((await action(february, 400)).message, /end date is January 31, 2025/);
  await prisma.project.update({
    where: { id: project.id },
    data: { endDate: new Date("2025-02-28"), closedAt: new Date("2025-01-19"), status: "COMPLETED" }
  });
  assert.match((await action(february, 400)).message, /closed on January 19, 2025.*first pay month/);
  assert.equal(await prisma.projectOperatingCostPlan.count(), 0);
  await action({ ...crew, employeeId: driller.id, amount: "1200.00" });
  await prisma.project.update({ where: { id: project.id }, data: { endDate: null, closedAt: null, status: project.status } });
  await action({ ...crew, employeeId: driller.id, amount: "1200.00" }, 409);
  await action({ ...crew, employeeId: helper.id, amount: "800.00", crewJob: "Assistant" });
  await action({ action: "create", kind: "FOOD", cadence: "DAILY", startsOn: "2025-01-02", endsOn: "2025-01-04", amount: "50", label: "Crew meals" });
  const generations = await Promise.all([action({ action: "generate" }), action({ action: "generate" })]);
  assert.deepEqual(generations.map((result) => result.count).sort(), [0, 2]);
  await assertTotals(0);
  const workspaceResponse = await GET(await request(endpoint + "?month=2025-01"), context);
  assert.equal(workspaceResponse.status, 200);
  assert.equal(workspaceResponse.headers.get("cache-control"), "private, no-store");
  const entries = await prisma.projectOperatingCostDraft.findMany({ include: { plan: true } });
  assert.equal(entries.length, 5);
  const crewIds = entries.filter((row) => row.plan.kind === "CREW_PAY").map((row) => row.id);
  const meals = entries.find((row) => row.costDate.toISOString().startsWith("2025-01-02"))!;
  const confirmMeals = { action: "confirm", kind: "FOOD", costDate: "2025-01-02", draftIds: [meals.id], expectedCents: 7500 };
  const confirmCrew = { action: "confirm", kind: "CREW_PAY", costDate: "2025-01-01", draftIds: crewIds, expectedCents: 200000 };
  await action({ action: "skip", id: meals.id });
  await action(confirmMeals, 409);
  await action({ action: "restore", id: meals.id });
  await action({ action: "edit", id: meals.id, amount: "75" });
  await action({ ...confirmMeals, expectedCents: 5000 }, 409);
  await action(confirmMeals);
  const results = await Promise.all([0, 1].map(async () => POST(await request(endpoint, manager, confirmCrew), context)));
  assert.deepEqual(results.map((response) => response.status).sort(), [200, 409]);
  const { expenseId } = await results.find((response) => response.ok)!.json();
  const posted = await prisma.expense.findMany({ where: { entrySource: PROJECT_OPERATING_COST_SOURCE } });
  assert.equal(posted.length, 2);
  assert.equal(posted.find((row) => row.id === expenseId)?.amount, 2000);
  assert.equal(await prisma.inventoryMovement.count(), 0);
  // A6 (19:50): two crew members, so Office sees real Expenses and the combined Labor total.
  const summary = await assertTotals(2075);
  assert.deepEqual(Object.fromEntries(summary.expenseByCategory.map((row: { category: string; total: number | string }) => [row.category, row.total])), { Labor: 2000, "Camp Food": 75 });
  const managerSummary = await assertTotals(2075, manager);
  assert.deepEqual(Object.fromEntries(managerSummary.expenseByCategory.map((row: { category: string; total: number }) => [row.category, row.total])), { Labor: 2000, "Camp Food": 75 });

  const laborPath = "/api/spending/expenses?category=lAbOr&projectId=" + project.id;
  async function assertLabor(actor = manager, expected = 2000, from = "2025-01-01") {
    const response = await spendingCategory(await request(laborPath + "&from=" + from + "&to=2025-01-31", actor));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    const payload = await response.json();
    assert.deepEqual(payload, {
      filters: { projectId: project.id, clientId: "all", rigId: "all", from, to: "2025-01-31", category: "lAbOr" },
      summary: { totalCost: expected, totalQuantity: 0 },
      detailMode: "project-total",
      rows: []
    });
  }
  await assertLabor();
  await assertLabor(admin);
  await assertLabor(manager, 0, "2025-01-02");
  // Jason's 11:54 rule (2 Dec 2026): a nameless project labour total is fine for Office, even
  // when it is one person's pay. Field still gets 403.
  await assertLabor(office);
  assert.equal((await spendingCategory(await request(laborPath, driller))).status, 403);
  assert.equal((await spendingCategory(await request("/api/spending/expenses?category=Labor", office))).status, 400);
  assert.equal((await spendingCategory(await request("/api/spending/expenses?category=Labor", manager))).status, 400);
  assert.equal((await expenseStatus(await request("/api/expenses/" + expenseId + "/status", manager, { action: "reopen" }), { params: Promise.resolve({ expenseId }) })).status, 409);
  await action({ action: "reverse", id: expenseId, reason: "Private correction" });
  await assertTotals(75);
  await assertLabor(manager, 0);
  assert.equal((await prisma.projectOperatingCostCorrection.findUnique({ where: { expenseId } }))?.reason, "Private correction");
  assert.doesNotMatch(JSON.stringify(await prisma.auditLog.findMany()), /Private Driller|Private Helper|private correction/i);
  await action(confirmCrew);
  await assertTotals(2075);
  console.log("Operating-cost regression passed: recurrence, approval boundaries, privacy, reconciliation, and reversal.");
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
