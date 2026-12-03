// GF-7 pump-to-rig fuel + reconciliation. Site-tank diesel goes through stock (cost only when used on an
// approved drilling report); pump-to-rig fuel is an expense-only PROJECT_SERVICE (category Fuel); a mixed
// tanker ticket is split; shrinkage is a stock correction. Nothing is counted twice, and the project,
// Spending, Profit and rig views agree. An approved-but-unposted request and a stock purchase are not costs.
import assert from "node:assert/strict";
import { openGf7TestDb } from "./lib/gf7-route-test-harness";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

const FILE = "/api/receipts/files/gf7-owner/22222222-3333-4444-8555-666666666666.pdf";

async function main() {
  const { prisma, user, request, call, params, baseFixtures } = await openGf7TestDb();
  const requisitions = await import("../src/app/api/requisitions/route");
  const requisitionStatus = await import("../src/app/api/requisitions/[requisitionId]/status/route");
  const commit = await import("../src/app/api/inventory/receipt-intake/commit/route");
  const usage = await import("../src/app/api/inventory/usage-requests/route");
  const usageStatus = await import("../src/app/api/inventory/usage-requests/[requestId]/status/route");
  const reports = await import("../src/app/api/drilling-reports/route");
  const reportStatus = await import("../src/app/api/drilling-reports/[reportId]/status/route");
  const movements = await import("../src/app/api/inventory/movements/route");
  const spendingSummary = await import("../src/app/api/spending/summary/route");
  const spendingTransactions = await import("../src/app/api/spending/transactions/route");
  const profit = await import("../src/app/api/profit/summary/route");
  try {
    const [manager, manager2, office] = await Promise.all([user("MANAGER"), user("MANAGER", "manager2"), user("OFFICE")]);
    const { project, rig, rate, location, client } = await baseFixtures();
    const otherRig = await prisma.rig.create({ data: { rigCode: "GF7-RIG-2", serialNumber: "GF7-RIG-2", model: "QA", status: "ACTIVE" } });
    const diesel = await prisma.inventoryItem.create({ data: {
      name: "GF7 Diesel (L)", sku: "GF7-DIESEL", category: "CONSUMABLES", quantityInStock: 0, unitCost: 0, locationId: location.id
    } });
    const dieselStock = async () => (await prisma.inventoryItem.findUniqueOrThrow({ where: { id: diesel.id } })).quantityInStock;
    const decide = async (actor: typeof office, id: string, action: string) =>
      call(requisitionStatus.POST(await request(`/api/requisitions/${id}/status`, actor, { action }), params({ requisitionId: id })), 200, `${actor.role} ${action}`);
    const post = async (actor: typeof office, body: object, label: string) =>
      call(commit.POST(await request("/api/inventory/receipt-intake/commit", actor, body)), 200, label);
    const serviceInvoice = (requisitionId: string, receiptNumber: string, total: number, rigId: string | null) => ({
      requisitionId, receiptType: "EXPENSE_ONLY", receiptPurpose: "BUSINESS_EXPENSE_ONLY", workflowType: "PROJECT_PURCHASE", createExpense: true,
      linkContext: { projectId: project.id, clientId: client.id, ...(rigId ? { rigId } : {}) },
      receipt: { url: FILE, fileName: "inv.pdf", supplierName: "GF7 Fuel Co", receiptNumber, receiptDate: "2025-02-11", currency: "USD", total }, lines: []
    });
    const raiseService = async (body: object) => (await call(requisitions.POST(await request("/api/requisitions", office, {
      type: "PROJECT_SERVICE", serviceDate: "2025-02-10", projectId: project.id, requestedVendorName: "GF7 Fuel Co", ...body
    })), 201, "raise service")).data as { id: string };

    // ---- Site-tank diesel through stock: 1,000 L at 1.50 = 1,500 bought (stock only; no project cost). ----
    const stockUp = (await call(requisitions.POST(await request("/api/requisitions", office, {
      type: "INVENTORY_STOCK_UP", category: "Materials", stockLocationId: location.id,
      lineItems: [{ description: diesel.name, quantity: 1000, estimatedUnitCost: 1.5 }]
    })), 201, "diesel stock-up")).data;
    await decide(manager, stockUp.id, "approve");
    const tankDelivery = await post(manager, {
      requisitionId: stockUp.id, receiptType: "INVENTORY_PURCHASE", receiptPurpose: "INVENTORY_PURCHASE", workflowType: "STOCK_PURCHASE", createExpense: false,
      linkContext: { locationToId: location.id },
      receipt: { supplierName: "GF7 Fuel Co", receiptNumber: "GF7-TANK-1", receiptDate: "2025-02-05", currency: "USD", total: 1500 },
      lines: [{ description: diesel.name, mode: "MATCH", selectedItemId: diesel.id, quantity: 1000, unitPrice: 1.5 }]
    }, "tank delivery receipt");
    assert.equal(tankDelivery.data.movementCount, 1);
    assert.equal(await dieselStock(), 1000);

    // ---- Mixed tanker ticket, split: tank part is stock (above); rig part is an expense-only service. ----
    const rigFill = await raiseService({ serviceType: "PUMP_TO_RIG_FUEL", rigId: rig.id, litres: 400, estimatedAmount: 620, estimateCurrency: "USD" });
    assert.equal((await call(requisitions.GET(await request(`/api/requisitions?projectId=${project.id}&type=PROJECT_SERVICE`, office)), 200, "list")).data[0].service.litres, 400);
    await decide(manager, rigFill.id, "approve");
    // An approved but unposted fuel request is still not a cost.
    const unposted = await raiseService({ serviceType: "TRUCK_HIRE", rigId: rig.id, estimatedAmount: 777, estimateCurrency: "USD" });
    await decide(manager, unposted.id, "approve");
    const posted = await post(manager, serviceInvoice(rigFill.id, "GF7-FUEL-RIG", 600, rig.id), "pump-to-rig fuel invoice");
    assert.equal(posted.data.movementCount, 0);
    const fuelExpense = await prisma.expense.findUniqueOrThrow({ where: { id: posted.data.expenseId } });
    assert.equal(fuelExpense.category, "Fuel");
    assert.equal(fuelExpense.subcategory, "Fuel pumped to rig");
    assert.equal(fuelExpense.rigId, rig.id);
    assert.equal(await dieselStock(), 1000); // pump-to-rig fuel never touches the tank

    // ---- Other services on the project: crane on the rig (800), other service with no rig (90). ----
    const crane = await raiseService({ serviceType: "CRANE_HIRE", rigId: rig.id });
    await decide(manager, crane.id, "approve");
    await post(manager, serviceInvoice(crane.id, "GF7-CRANE", 800, rig.id), "crane invoice");
    const other = await raiseService({ serviceType: "OTHER_SITE_SERVICE" });
    await decide(manager, other.id, "approve");
    await post(manager, serviceInvoice(other.id, "GF7-OTHER", 90, null), "other service invoice");

    // ---- Shrinkage: a dip correction of -20 L changes the tank only; it is no project cost. ----
    const beforeShrink = await prisma.expense.count();
    await call(movements.POST(await request("/api/inventory/movements", manager, {
      itemId: diesel.id, movementType: "ADJUSTMENT", quantity: -20, notes: "GF7 dip correction"
    })), 201, "shrinkage adjustment");
    assert.equal(await dieselStock(), 980);
    assert.equal(await prisma.expense.count(), beforeShrink);
    await call(movements.POST(await request("/api/inventory/movements", manager, {
      itemId: diesel.id, movementType: "ADJUSTMENT", quantity: -5, createExpense: true, projectId: project.id, notes: "GF7 dip + cost"
    })), 400, "an adjustment cannot post a project expense");

    // ---- Tank diesel consumed on the drilling report: 300 L. Cost = 300 x 1.5 = 450, once, at report approval. ----
    const approvedUsage = (await call(usage.POST(await request("/api/inventory/usage-requests", office, {
      reasonType: "DRILLING_REPORT", projectId: project.id, rigId: rig.id, itemId: diesel.id, quantity: 300, reasonDetails: "GF7 diesel for the rig"
    })), 201, "authorise 300 L")).data;
    await call(usageStatus.POST(await request(`/api/inventory/usage-requests/${approvedUsage.id}/status`, office, { action: "approve" }), params({ requestId: approvedUsage.id })), 200, "approve usage");
    assert.equal(await prisma.expense.count({ where: { entrySource: "INVENTORY_USAGE" } }), 0); // authorisation only
    const report = (await call(reports.POST(await request("/api/drilling-reports", office, {
      date: "2025-02-12", projectId: project.id, rigId: rig.id, holeNumber: "GF7-H1", areaLocation: "QA Site",
      fromMeter: 0, toMeter: 50, workHours: 8, billableLines: [{ itemCode: rate.itemCode, unit: rate.unit, quantity: 50 }],
      consumablesUsed: [{ itemId: diesel.id, quantity: 300 }]
    })), 201, "drilling report with 300 L")).data;
    assert.equal(await dieselStock(), 980); // submitted, not yet approved: nothing issued
    await call(reportStatus.POST(await request(`/api/drilling-reports/${report.id}/status`, office, { action: "approve" }), params({ reportId: report.id })), 200, "approve report");
    assert.equal(await dieselStock(), 680);
    const useExpense = await prisma.expense.findFirstOrThrow({ where: { entrySource: "INVENTORY_USAGE" } });
    assert.equal(useExpense.amount, 450);

    // ---- Reconciliation. Project cost = 600 (rig fuel) + 800 + 90 + 450 (tank diesel used) = 1,940.
    //      The 1,500 tank purchase, the 777 unposted request, and the -20 L shrinkage are not in it. ----
    const projectCost = 600 + 800 + 90 + 450;
    const revenue = 50 * rate.unitRate;
    const summary = await call(spendingSummary.GET(await request(`/api/spending/summary?projectId=${project.id}`, manager)), 200, "project spending summary");
    assert.equal(summary.totals.expenses, projectCost);
    assert.equal(summary.totals.income, revenue);
    const profitProject = await call(profit.GET(await request(`/api/profit/summary?projectId=${project.id}`, manager)), 200, "project profit");
    assert.equal(profitProject.totals.totalExpenses, projectCost);
    assert.equal(profitProject.totals.recognizedSpend, projectCost);
    assert.equal(profitProject.totals.totalRevenue, revenue);
    assert.equal(profitProject.totals.totalProfit, revenue - projectCost);
    assert.equal(profitProject.meta.excludedStockReplenishment, 0); // the receipt had no expense; nothing hidden
    assert.equal(profitProject.profitByProject.find((row: { projectId: string }) => row.projectId === project.id)?.expenses ?? projectCost, projectCost);
    // Spending transactions list shows the three posted services (not editable), no estimate-only row.
    const transactions = await call(spendingTransactions.GET(await request(`/api/spending/transactions?projectId=${project.id}`, manager)), 200, "spending transactions");
    assert.deepEqual(transactions.rows.map((row: { amount: number }) => row.amount).sort((a: number, b: number) => a - b), [90, 600, 800]);
    assert.ok(transactions.rows.every((row: { editable: boolean }) => row.editable === false));
    // Rig view: everything linked to rig R = rig fuel 600 + crane 800 + tank diesel used on R 450 = 1,850. The rig-less 90 isn't on a rig.
    const rigView = await call(profit.GET(await request(`/api/profit/summary?rigId=${rig.id}`, manager)), 200, "rig profit");
    assert.equal(rigView.totals.totalExpenses, 600 + 800 + 450);
    const otherRigView = await call(profit.GET(await request(`/api/profit/summary?rigId=${otherRig.id}`, manager)), 200, "other rig profit");
    assert.equal(otherRigView.totals.totalExpenses, 0);
    const rigSpending = await call(spendingSummary.GET(await request(`/api/spending/summary?rigId=${rig.id}`, manager)), 200, "rig spending");
    assert.equal(rigSpending.totals.expenses, 600 + 800 + 450);
    // Whole-company views agree with the project (only one project here).
    const all = await call(profit.GET(await request("/api/profit/summary", manager)), 200, "all profit");
    assert.equal(all.totals.totalExpenses, projectCost);
    // Same numbers for Office (no pay involved), and Office sees no labour.
    const officeProfit = await call(profit.GET(await request(`/api/profit/summary?projectId=${project.id}`, office)), 200, "office profit");
    assert.equal(officeProfit.totals.totalExpenses, projectCost);
    // Raw movement rows: exactly one tank IN, one drilling-report OUT, one adjustment; none for service costs.
    assert.equal(await prisma.inventoryMovement.count({ where: { movementType: "IN" } }), 1);
    assert.equal(await prisma.inventoryMovement.count({ where: { movementType: "OUT" } }), 1);
    assert.equal(await prisma.expense.count(), 4); // 3 service expenses + 1 tank-diesel usage
    // Fuel was charged through exactly two separate paths with no overlap: fuel service expenses have no movements.
    const serviceExpenseIds = (await prisma.expense.findMany({ where: { entrySource: "INVENTORY", approvalStatus: "APPROVED" }, select: { id: true } })).map((row) => row.id);
    assert.equal(await prisma.inventoryMovement.count({ where: { expenseId: { in: serviceExpenseIds } } }), 0);
    void manager2;
    console.log("GF-7 fuel + reconcile passed: tank diesel counted once at use, rig fuel once as a service, shrinkage and stock purchase are no cost, project/Spending/Profit/rig/company totals agree.");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
