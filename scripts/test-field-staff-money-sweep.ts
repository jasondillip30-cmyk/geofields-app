// Prod Field/Staff money-route sweep (Sentinel L1-L10 at bfb2bde, on top of the drilling-reports hotfix).
// Roles without finance:view (Field, Staff, Mechanic) must not receive money keys from:
//   L1 GET /api/projects, L2 PATCH /api/drilling-reports/[reportId], L3 POST .../[reportId]/status,
//   L4 GET /api/rigs, L5 GET /api/drilling-reports/consumables.
// L6-L10 project commercial GETs need finance:view: Field and Staff get 403, Office gets 200.
// Office (finance:view) still receives the money values.
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import * as reports from "../src/app/api/drilling-reports/route";
import * as reportById from "../src/app/api/drilling-reports/[reportId]/route";
import * as reportStatus from "../src/app/api/drilling-reports/[reportId]/status/route";
import * as consumables from "../src/app/api/drilling-reports/consumables/route";
import * as projects from "../src/app/api/projects/route";
import * as rigs from "../src/app/api/rigs/route";
import * as spendingReport from "../src/app/api/spending/drilling-reports/[reportId]/route";
import * as commercials from "../src/app/api/projects/[projectId]/commercials/route";
import * as changeOrders from "../src/app/api/projects/[projectId]/commercials/change-orders/route";
import * as invoices from "../src/app/api/projects/[projectId]/invoices/route";
import * as payments from "../src/app/api/projects/[projectId]/invoices/[invoiceId]/payments/route";
import * as laborEntries from "../src/app/api/projects/[projectId]/labor-entries/route";
import { RESPONSE_MONEY_KEYS } from "../src/lib/auth/response-money";
import { signSessionToken } from "../src/lib/auth/session";
import type { AuthSession } from "../src/lib/auth/session-types";
import { prisma } from "../src/lib/prisma";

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
  const url = new URL(process.env.DATABASE_URL || "http://invalid");
  assert.equal(process.env.GEOFIELDS_PROD_LEAK_TEST, "1", "Set GEOFIELDS_PROD_LEAK_TEST=1 to confirm the disposable DB.");
  assert.equal(url.protocol, "postgresql:");
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.pathname, "/geofields_prodsweep_test");
  const [db] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
  assert.equal(db.name, "geofields_prodsweep_test");
  assert.equal(await prisma.user.count(), 0, "Use an empty disposable database.");

  async function user(role: AuthSession["role"]) {
    return prisma.user.create({
      data: { email: `${role.toLowerCase()}-sweep@example.invalid`, fullName: `Sweep ${role}`, role, passwordHash: "synthetic-not-a-login" }
    });
  }
  const [office, field, staff, mechanic] = await Promise.all([user("OFFICE"), user("FIELD"), user("STAFF"), user("MECHANIC")]);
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
    const token = await signSessionToken({ userId: actor.id, role: actor.role, email: actor.email, name: actor.fullName });
    return new NextRequest("http://localhost" + path, {
      method: method || (body === undefined ? "GET" : "POST"),
      headers: { cookie: "gf_session=" + token, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
  }
  async function call(response: Promise<Response> | Response, status: number, label: string) {
    const resolved = await response;
    const text = await resolved.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    assert.equal(resolved.status, status, `${label}: expected ${status}, got ${resolved.status} ${text.slice(0, 300)}`);
    return json as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  }
  const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });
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

  // L6-L10 commercial GETs: finance:view only.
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
    await check(`${label} OFFICE 200`, async () => { await call(run(office), 200, `${label} office`); });
  }

  if (failures.length) {
    console.error(`Field/Staff money sweep: ${failures.length} check(s) failed:\n- ${failures.join("\n- ")}`);
    process.exitCode = 1;
    return;
  }
  console.log("Prod Field/Staff money sweep passed: L1-L5 omit money keys for Field/Staff/Mechanic; L6-L10 need finance:view; Office keeps money.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
