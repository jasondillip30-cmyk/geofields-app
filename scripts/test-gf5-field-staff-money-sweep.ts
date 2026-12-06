// Wave 1 Field/Staff money-route sweep (Sentinel L1-L9 and the Field part of L12 at 4899834).
// Roles without finance:view (Field, Staff, Mechanic) must not receive money keys from:
//   L1 GET /api/projects, L2 PATCH /api/drilling-reports/[reportId], L3 POST .../[reportId]/status,
//   L4 GET /api/rigs, L5 GET /api/drilling-reports/consumables.
// L6-L9 project commercial GETs need finance:view: Field and Staff get 403, Office gets 200.
// L10 labor-entries already needs finance:edit on Wave 1 (regression check: Field and Staff get 403).
// L12: Field's POST /api/inventory/usage-requests 201 must not echo item.unitCost. Staff keeps it
// (Jason, 2026-12-05: Staff and Mechanic may see inventory costs).
// Office (finance:view) still receives the money values.
import assert from "node:assert/strict";
import { openGf5TestDb } from "./lib/gf5-route-test-harness";
import { RESPONSE_MONEY_KEYS } from "../src/lib/auth/response-money";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

// Checked independently of the helper so a shrunk key list cannot hide a leak.
const MONEY_KEYS = [
  "billableAmount", "calculatedBillableAmount", "billableActivity", "contractRatePerM", "contractDayRate",
  "contractLumpSumValue", "budgetAmount", "unitRate", "unitCost", "costRatePerDay", "costRatePerHour",
  "addedValue", "totalPaid", "outstandingAmount", "revenue", "totalCost", "amount"
];

function moneyKeyPaths(value: unknown, path = ""): string[] {
  if (Array.isArray(value)) return value.flatMap((item, i) => moneyKeyPaths(item, `${path}[${i}]`));
  if (!value || typeof value !== "object") return [];
  const found: string[] = [];
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const next = path ? `${path}.${key}` : key;
    if (MONEY_KEYS.includes(key)) found.push(next);
    found.push(...moneyKeyPaths(child, next));
  }
  return found;
}
function assertNoMoneyKeys(body: unknown, label: string) {
  const paths = moneyKeyPaths(body);
  assert.deepEqual(paths, [], `${label}: unexpected money keys: ${paths.join(", ")}`);
}

async function main() {
  for (const key of MONEY_KEYS) assert.ok(RESPONSE_MONEY_KEYS.has(key), `helper omits ${key}`);
  const { prisma, user, request: harnessRequest, call, params } = await openGf5TestDb();
  const reports = await import("../src/app/api/drilling-reports/route");
  const reportById = await import("../src/app/api/drilling-reports/[reportId]/route");
  const reportStatus = await import("../src/app/api/drilling-reports/[reportId]/status/route");
  const consumables = await import("../src/app/api/drilling-reports/consumables/route");
  const projects = await import("../src/app/api/projects/route");
  const rigs = await import("../src/app/api/rigs/route");
  const commercials = await import("../src/app/api/projects/[projectId]/commercials/route");
  const changeOrders = await import("../src/app/api/projects/[projectId]/commercials/change-orders/route");
  const invoices = await import("../src/app/api/projects/[projectId]/invoices/route");
  const payments = await import("../src/app/api/projects/[projectId]/invoices/[invoiceId]/payments/route");
  const laborEntries = await import("../src/app/api/projects/[projectId]/labor-entries/route");
  const usage = await import("../src/app/api/inventory/usage-requests/route");
  const spendingReport = await import("../src/app/api/spending/drilling-reports/[reportId]/route");
  try {
  const [office, field, staff, mechanic] = await Promise.all([user("OFFICE"), user("FIELD"), user("STAFF"), user("MECHANIC")]);
  await prisma.user.updateMany({ where: { id: { in: [field.id, staff.id] } }, data: { currentAssignment: "SW-RIG-1" } });
  type Actor = typeof field;
  const client = await prisma.client.create({ data: { name: "Sweep Synthetic Client" } });
  const rig = await prisma.rig.create({
    data: { rigCode: "SW-RIG-1", serialNumber: "SW-RIG-1", model: "QA", status: "ACTIVE", costRatePerDay: 500, costRatePerHour: 60 }
  });
  const project = await prisma.project.create({
    data: {
      name: "Sweep Synthetic Project", clientId: client.id, assignedRigId: rig.id, location: "QA Site",
      startDate: new Date("2025-01-01"), status: "ACTIVE", contractRatePerM: 85, contractDayRate: 1200, contractLumpSumValue: 9000
    }
  });
  const rate = await prisma.projectBillingRateItem.create({
    data: { projectId: project.id, itemCode: "METERS", label: "Drilling", unit: "meter", unitRate: 100 }
  });
  await prisma.budgetPlan.create({
    data: {
      scopeType: "PROJECT", name: "Sweep budget", amount: 50000, periodStart: new Date("2025-01-01"), periodEnd: new Date("2026-12-31"),
      projectId: project.id, createdById: office.id, updatedById: office.id
    }
  });
  const location = await prisma.inventoryLocation.create({ data: { name: "Sweep Main Store" } });
  const item = await prisma.inventoryItem.create({
    data: { name: "Sweep Core Tray", sku: "SW-TRAY", category: "CONSUMABLES", quantityInStock: 10, unitCost: 25, locationId: location.id }
  });
  await prisma.inventoryMovement.create({
    data: {
      itemId: item.id, movementType: "IN", quantity: 5, unitCost: 25, totalCost: 125, date: new Date("2025-02-01"),
      projectId: project.id, locationToId: location.id, performedByUserId: office.id
    }
  });
  await prisma.projectChangeOrder.create({ data: { projectId: project.id, description: "Extra hole", addedValue: 2000 } });
  const invoice = await prisma.projectInvoice.create({
    data: { projectId: project.id, invoiceNumber: "SW-INV-1", issueDate: new Date("2025-02-01"), amount: 1000 }
  });
  await prisma.projectLaborEntry.create({
    data: { projectId: project.id, workDate: new Date("2025-02-01"), hoursWorked: 8, hourlyRate: 30, totalCost: 240 }
  });

  async function request(actor: Actor, path: string, body?: unknown, method?: string) {
    return harnessRequest(path, actor, body, method);
  }
  const failures: string[] = [];
  async function check(label: string, fn: () => Promise<void>) {
    try { await fn(); } catch (error) { failures.push(`${label}: ${(error as Error).message.split("\n")[0]}`); }
  }

  // L1 GET /api/projects (three return paths). Field, Staff and Mechanic pass the any-of gate.
  const projectPaths = ["/api/projects", `/api/projects?projectId=${project.id}`, `/api/projects?clientId=${client.id}`];
  for (const actor of [field, staff, mechanic]) {
    for (const path of projectPaths) {
      await check(`L1 ${actor.role} GET ${path}`, async () => {
        const body = await call(projects.GET(await request(actor, path)), 200, `${actor.role} projects`);
        assert.ok(body.data.length >= 1, "project still listed");
        assert.equal(body.data[0].name, project.name);
        assertNoMoneyKeys(body, `${actor.role} ${path}`);
      });
    }
  }
  await check("L1 OFFICE keeps money", async () => {
    for (const path of projectPaths) {
      const body = await call(projects.GET(await request(office, path)), 200, `office ${path}`);
      const row = body.data.find((p: { id: string }) => p.id === project.id);
      assert.equal(row.contractRatePerM, 85);
      assert.equal(row.contractDayRate, 1200);
      assert.equal(row.budgetAmount, 50000);
      assert.equal(row.billingRateItems[0].unitRate, 100);
    }
  });

  // L4 GET /api/rigs (three return paths).
  const rigPaths = ["/api/rigs", `/api/rigs?projectId=${project.id}`, `/api/rigs?clientId=${client.id}`];
  for (const actor of [field, staff, mechanic]) {
    for (const path of rigPaths) {
      await check(`L4 ${actor.role} GET ${path}`, async () => {
        const body = await call(rigs.GET(await request(actor, path)), 200, `${actor.role} rigs`);
        assert.equal(body.data[0].rigCode, rig.rigCode, "rig still listed");
        assertNoMoneyKeys(body, `${actor.role} ${path}`);
      });
    }
  }
  await check("L4 OFFICE keeps money", async () => {
    for (const path of rigPaths) {
      const body = await call(rigs.GET(await request(office, path)), 200, `office ${path}`);
      assert.equal(body.data[0].costRatePerDay, 500);
      assert.equal(body.data[0].costRatePerHour, 60);
    }
  });

  // L5 GET /api/drilling-reports/consumables.
  const consumablesPath = `/api/drilling-reports/consumables?projectId=${project.id}`;
  for (const actor of [field, staff]) {
    await check(`L5 ${actor.role} consumables`, async () => {
      const body = await call(consumables.GET(await request(actor, consumablesPath)), 200, `${actor.role} consumables`);
      assert.equal(body.data.length, 1, "pool row still listed");
      assert.equal(body.data[0].itemId, item.id);
      assert.equal(body.data[0].availableNow, 5);
      assertNoMoneyKeys(body, `${actor.role} consumables`);
    });
  }
  await check("L5 OFFICE keeps unitCost", async () => {
    const body = await call(consumables.GET(await request(office, consumablesPath)), 200, "office consumables");
    assert.equal(body.data[0].unitCost, 25);
  });

  // L2 PATCH own report and L3 submit own report.
  const payload = (holeNumber: string, meters: number) => ({
    date: "2025-02-03", projectId: project.id, rigId: rig.id, holeNumber, areaLocation: "QA Site",
    fromMeter: 0, toMeter: meters, workHours: 2, billableLines: [{ itemCode: rate.itemCode, unit: rate.unit, quantity: meters }]
  });
  const ownReports = new Map<string, string>();
  for (const actor of [field, staff, office]) {
    const created = await call(reports.POST(await request(actor, "/api/drilling-reports", payload(`SW-${actor.role}`, 10))), 201, `${actor.role} creates report`);
    ownReports.set(actor.id, created.data.id);
  }
  // F-ML-1 (Scout): PATCH echoes inventoryMovements[].totalCost and .expense.amount, so give each report a stock-out and expense.
  for (const actor of [field, staff, office]) {
    const reportId = ownReports.get(actor.id)!;
    const expense = await prisma.expense.create({
      data: {
        date: new Date("2025-02-03"), amount: 50, category: "Consumables", entrySource: "INVENTORY", approvalStatus: "APPROVED",
        enteredByUserId: actor.id, submittedAt: new Date("2025-02-03"), projectId: project.id, rigId: rig.id, clientId: client.id
      }
    });
    await prisma.inventoryMovement.create({
      data: {
        itemId: item.id, movementType: "OUT", contextType: "DRILLING_REPORT", quantity: 1, unitCost: 25, totalCost: 50,
        date: new Date("2025-02-03"), drillReportId: reportId, expenseId: expense.id, projectId: project.id, rigId: rig.id,
        clientId: client.id, locationFromId: location.id, performedByUserId: actor.id
      }
    });
  }
  for (const actor of [field, staff, office]) {
    const reportId = ownReports.get(actor.id)!;
    await check(`L2 ${actor.role} PATCH own report`, async () => {
      const body = await call(
        reportById.PATCH(await request(actor, `/api/drilling-reports/${reportId}`, payload(`SW-${actor.role}`, 12), "PATCH"), params({ reportId })),
        200,
        `${actor.role} PATCH`
      );
      assert.equal(body.data.totalMetersDrilled, 12);
      assert.equal(body.data.inventoryMovements.length, 1, "movement still listed");
      assert.equal(body.data.inventoryMovements[0].quantity, 1);
      if (actor === office) {
        assert.ok(body.data.billableAmount > 0, "office PATCH keeps billableAmount");
        assert.equal(body.data.inventoryMovements[0].totalCost, 50, "office PATCH keeps movement totalCost");
        assert.equal(body.data.inventoryMovements[0].expense.amount, 50, "office PATCH keeps expense amount");
      } else {
        assertNoMoneyKeys(body, `${actor.role} PATCH`);
      }
    });
    await prisma.drillReport.update({ where: { id: reportId }, data: { approvalStatus: "DRAFT", submittedAt: null } });
    await check(`L3 ${actor.role} submit own report`, async () => {
      const body = await call(
        reportStatus.POST(await request(actor, `/api/drilling-reports/${reportId}/status`, { action: "submit" }), params({ reportId })),
        200,
        `${actor.role} submit`
      );
      assert.equal(body.data.approvalStatus, "SUBMITTED");
      if (actor === office) {
        assert.ok(body.data.billableAmount > 0, "office submit keeps billableAmount");
      } else {
        assertNoMoneyKeys(body, `${actor.role} submit`);
      }
    });
  }

  // F-RA4 (Scout): GET /api/spending/drilling-reports/[reportId] must OMIT billableAmount and movement totalCost (not send 0).
  for (const actor of [field, staff, office]) {
    const reportId = ownReports.get(actor.id)!;
    await prisma.drillReport.update({ where: { id: reportId }, data: { approvalStatus: "APPROVED", approvedAt: new Date("2025-02-04"), approvedById: office.id } });
    await check(`F-RA4 ${actor.role} spending report detail`, async () => {
      const body = await call(
        spendingReport.GET(await request(actor, `/api/spending/drilling-reports/${reportId}`), params({ reportId })),
        200,
        `${actor.role} spending detail`
      );
      assert.equal(body.data.id, reportId);
      assert.equal(body.data.totalMetersDrilled, 12);
      assert.equal(body.data.inventoryMovements.length, 1, "movement still listed");
      assert.equal(body.data.inventoryMovements[0].quantity, 1);
      if (actor === office) {
        assert.ok(body.data.billableAmount > 0, "office keeps billableAmount");
        assert.equal(body.data.inventoryMovements[0].totalCost, 50, "office keeps movement totalCost");
      } else {
        assert.ok(!("billableAmount" in body.data), "billableAmount key must be omitted, not 0");
        assert.ok(!("totalCost" in body.data.inventoryMovements[0]), "movement totalCost key must be omitted, not 0");
        assertNoMoneyKeys(body, `${actor.role} spending detail`);
      }
    });
  }

  // L6-L9 commercial GETs: finance:view only. L10 (finance:edit on Wave 1) stays closed to Field/Staff.
  const pid = { projectId: project.id };
  const commercialCalls: Array<[string, (actor: Actor) => Promise<Response>]> = [
    ["L6 commercials", async (a) => commercials.GET(await request(a, `/api/projects/${project.id}/commercials`), params(pid))],
    ["L7 change-orders", async (a) => changeOrders.GET(await request(a, `/api/projects/${project.id}/commercials/change-orders`), params(pid))],
    ["L8 invoices", async (a) => invoices.GET(await request(a, `/api/projects/${project.id}/invoices`), params(pid))],
    ["L9 payments", async (a) => payments.GET(await request(a, `/api/projects/${project.id}/invoices/${invoice.id}/payments`), params({ projectId: project.id, invoiceId: invoice.id }))],
    ["L10 labor-entries", async (a) => laborEntries.GET(await request(a, `/api/projects/${project.id}/labor-entries`), params(pid))]
  ];
  for (const [label, run] of commercialCalls) {
    for (const actor of [field, staff]) {
      await check(`${label} ${actor.role} 403`, async () => { await call(run(actor), 403, `${label} ${actor.role}`); });
    }
    if (!label.startsWith("L10")) {
      await check(`${label} OFFICE 200`, async () => { await call(run(office), 200, `${label} office`); });
    }
  }

  // L12 Field part: Field's usage-request POST 201 must not echo item.unitCost; Staff keeps it by decision.
  const usageBody = { reasonType: "DRILLING_REPORT", projectId: project.id, rigId: rig.id, itemId: item.id, quantity: 1, reasonDetails: "Sweep running low" };
  await check("L12 FIELD usage-request POST", async () => {
    const body = await call(usage.POST(await request(field, "/api/inventory/usage-requests", usageBody)), 201, "field usage POST");
    assert.equal(body.data.status, "SUBMITTED");
    assert.equal(body.data.item.id, item.id, "item still echoed");
    assertNoMoneyKeys(body, "field usage POST");
  });
  await check("L12 STAFF usage-request POST keeps unitCost", async () => {
    const body = await call(usage.POST(await request(staff, "/api/inventory/usage-requests", usageBody)), 201, "staff usage POST");
    assert.equal(body.data.item.unitCost, 25, "Staff may see inventory costs");
  });

  if (failures.length) {
    console.error(`Field/Staff money sweep: ${failures.length} check(s) failed:\n- ${failures.join("\n- ")}`);
    process.exitCode = 1;
    return;
  }
  console.log("Wave 1 Field/Staff money sweep passed: L1-L5 and Field L12 omit money keys; L6-L9 need finance:view; L10 stays closed; Office keeps money.");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
