// Scout integration findings F-B (Q10 C3 in /api/cost-tracking/summary) and F-A (Office budgets
// categoryTotals double counting Labor). Synthetic data only; reproduces Scout's numbers:
//   F-B: a maintenance request with 3 stock-IN purchases (1,000 + 500 + 400) shows 1,900; correct is 400.
//   F-A: a project with 10,100 of Labor shows Office categoryTotals summing to 26,750 instead of 16,650.
import assert from "node:assert/strict";
import { openGf5TestDb } from "./lib/gf5-route-test-harness";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

async function main() {
  const h = await openGf5TestDb();
  const { prisma, user, request, call, baseFixtures } = h;
  const costTracking = await import("../src/app/api/cost-tracking/summary/route");
  const budgets = await import("../src/app/api/budgets/summary/route");
  try {
    const [admin, manager, office] = await Promise.all([user("ADMIN"), user("MANAGER"), user("OFFICE")]);
    const { project, rig, location } = await baseFixtures();
    const date = new Date("2025-01-10T00:00:00.000Z");
    const expense = (amount: number, category: string, entrySource = "SYSTEM", extra: Record<string, unknown> = {}, when = date) =>
      prisma.expense.create({ data: {
        date: when, amount, category, entrySource, approvalStatus: "APPROVED", approvedAt: when, approvedById: manager.id,
        enteredByUserId: office.id, submittedAt: when, projectId: project.id, rigId: rig.id, clientId: project.clientId, ...extra
      } });
    const q = `projectId=${project.id}&from=2025-01-01&to=2025-01-31`;

    // ---- F-B: maintenance request with three stock-IN purchases, 400 of which was issued.
    const mechanic = await prisma.mechanic.create({ data: { fullName: "Release Mechanic", specialization: "Rigs" } });
    const maintenance = await prisma.maintenanceRequest.create({ data: {
      mechanicId: mechanic.id, requestCode: "REL-MR-1", requestDate: date, rigId: rig.id, projectId: project.id, clientId: project.clientId,
      issueDescription: "Synthetic service", materialsNeeded: "Seals", urgency: "LOW", photoUrls: "[]", status: "IN_REPAIR"
    } });
    const item = await prisma.inventoryItem.create({ data: {
      name: "Release Seal", sku: "REL-SEAL", category: "SPARE_PARTS", quantityInStock: 0, unitCost: 1, locationId: location.id
    } });
    const movement = (type: "IN" | "OUT", expenseId: string, totalCost: number) => prisma.inventoryMovement.create({ data: {
      itemId: item.id, movementType: type, quantity: totalCost, unitCost: 1, totalCost, date, expenseId,
      projectId: project.id, rigId: rig.id, clientId: project.clientId, maintenanceRequestId: maintenance.id,
      ...(type === "IN" ? { locationToId: location.id } : { locationFromId: location.id })
    } });
    for (const amount of [1000, 500]) await movement("IN", (await expense(amount, "Spare Parts", "INVENTORY")).id, amount);
    await movement("IN", (await expense(400, "Spare Parts", "INVENTORY")).id, 400);
    const issued = await expense(400, "Spare Parts", "INVENTORY");
    await movement("OUT", issued.id, 400);

    const summary = await call(costTracking.GET(await request(`/api/cost-tracking/summary?${q}`, manager)), 200, "manager cost tracking");
    const row = summary.costByMaintenanceRequest.find((entry: { id: string }) => entry.id === maintenance.id);
    assert.ok(row, "maintenance request row");
    assert.equal(row.totalLinkedCost, 400, "only the issued 400 is maintenance cost, not 1,900 (C3 double count)");
    assert.equal(row.linkedPurchaseCount, 1);
    const officeSummary = await call(costTracking.GET(await request(`/api/cost-tracking/summary?${q}`, office)), 200, "office cost tracking");
    assert.equal(officeSummary.costByMaintenanceRequest.find((entry: { id: string }) => entry.id === maintenance.id).totalLinkedCost, 400);

    // ---- F-A: March window, Labor 10,100 (two postings) plus 6,550 of other spend: 16,650 as on Scout's Savanna case.
    const march = new Date("2025-03-10T00:00:00.000Z");
    const qMarch = `projectId=${project.id}&from=2025-03-01&to=2025-03-31`;
    await expense(6200, "Labor", "SYSTEM", {}, march);
    await expense(3900, "Labor", "SYSTEM", {}, march);
    await expense(2040, "Fuel", "SYSTEM", {}, march);
    await expense(620, "Travel", "SYSTEM", {}, march);
    await expense(1570, "Camp Food", "SYSTEM", {}, march);
    await expense(1100, "Office Supplies", "SYSTEM", {}, march);
    await expense(1220, "Office Supplies", "SYSTEM", {}, march);
    const adminBudget = await call(budgets.GET(await request(`/api/budgets/summary?${qMarch}`, admin)), 200, "admin budgets");
    const officeBudget = await call(budgets.GET(await request(`/api/budgets/summary?${qMarch}`, office)), 200, "office budgets");
    const sum = (totals: Record<string, number>) => Math.round(Object.values(totals).reduce((a, b) => a + b, 0) * 100) / 100;
    const recognized = adminBudget.totals.recognizedSpend;
    assert.equal(recognized, 16650, "Admin total");
    assert.equal(sum(adminBudget.classification.categoryTotals), recognized);
    assert.equal(officeBudget.totals.recognizedSpend, recognized);
    const officeTotals = officeBudget.classification.categoryTotals as Record<string, number>;
    assert.equal(officeTotals.labor, 10100, "Office sees the nameless Labor total");
    assert.equal(sum(officeTotals), recognized, "Office category totals sum to recognized spend (no 26,750 double count)");
    assert.equal(officeTotals.miscellaneous, adminBudget.classification.categoryTotals.miscellaneous - 10100);
    assert.equal(sum(officeBudget.classification.audit.categoryTotals), recognized, "audit category totals too");
    assert.equal(officeBudget.classification.audit.categoryTotals.labor, 10100);
    // Admin keeps the unchanged shape (labour inside miscellaneous, no separate key).
    assert.equal(adminBudget.classification.categoryTotals.labor, undefined);
    // No names, rates or ids for Office.
    assert.doesNotMatch(JSON.stringify(officeBudget), /hourlyRate|personLabel|employeeName|crewRole/);
    console.log("Release money totals passed: C3 per-request cost 400 (not 1,900); Office budgets category totals sum to recognized spend with Labor 10,100 (not double counted).");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
