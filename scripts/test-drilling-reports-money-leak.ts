// Prod money leak (Sentinel F4/F5 at bfb2bde): GET and non-offline POST /api/drilling-reports
// must omit billableAmount, calculatedBillableAmount, billableActivity, contractRatePerM,
// movement totalCost, and nested expense amount when the session lacks finance:view.
// Field and Staff never receive those keys (omitted, not null). A finance:view role still receives them.
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { GET, POST } from "../src/app/api/drilling-reports/route";
import { signSessionToken } from "../src/lib/auth/session";
import type { AuthSession } from "../src/lib/auth/session-types";
import { prisma } from "../src/lib/prisma";

const MONEY_KEYS = [
  "billableAmount",
  "calculatedBillableAmount",
  "billableActivity",
  "contractRatePerM",
  "totalCost",
  "amount"
] as const;

function moneyKeyPaths(value: unknown, path = ""): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((item, i) => moneyKeyPaths(item, `${path}[${i}]`));
  }
  if (!value || typeof value !== "object") return [];
  const found: string[] = [];
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    const next = path ? `${path}.${key}` : key;
    if ((MONEY_KEYS as readonly string[]).includes(key)) found.push(next);
    found.push(...moneyKeyPaths(child, next));
  }
  return found;
}

function assertNoMoneyKeys(body: unknown, label: string) {
  const paths = moneyKeyPaths(body);
  assert.deepEqual(paths, [], `${label}: unexpected money keys: ${paths.join(", ")}`);
}

async function main() {
  const url = new URL(process.env.DATABASE_URL || "http://invalid");
  assert.equal(process.env.GEOFIELDS_PROD_LEAK_TEST, "1", "Set GEOFIELDS_PROD_LEAK_TEST=1 to confirm the disposable DB.");
  assert.equal(url.protocol, "postgresql:");
  assert.equal(url.hostname, "127.0.0.1");
  assert.match(url.port, /^[0-9]+$/);
  assert.equal(url.pathname, "/geofields_prodleak_test");
  assert.equal(url.search, "");
  const [db] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
  assert.equal(db.name, "geofields_prodleak_test");
  assert.equal(await prisma.user.count(), 0, "Use an empty disposable database.");

  async function user(role: AuthSession["role"]) {
    return prisma.user.create({
      data: {
        email: `${role.toLowerCase()}-prodleak@example.invalid`,
        fullName: `Prodleak ${role}`,
        role,
        passwordHash: "synthetic-not-a-login"
      }
    });
  }
  const [office, field, staff] = await Promise.all([user("OFFICE"), user("FIELD"), user("STAFF")]);
  const client = await prisma.client.create({ data: { name: "Prodleak Synthetic Client" } });
  const rig = await prisma.rig.create({
    data: { rigCode: "PL-RIG-1", serialNumber: "PL-RIG-1", model: "QA", status: "ACTIVE" }
  });
  const project = await prisma.project.create({
    data: {
      name: "Prodleak Synthetic Project",
      clientId: client.id,
      assignedRigId: rig.id,
      location: "QA Site",
      startDate: new Date("2025-01-01"),
      status: "ACTIVE",
      contractRatePerM: 85
    }
  });
  const rate = await prisma.projectBillingRateItem.create({
    data: { projectId: project.id, itemCode: "METERS", label: "Drilling", unit: "meter", unitRate: 100 }
  });
  const location = await prisma.inventoryLocation.create({ data: { name: "Prodleak Main Store" } });

  async function request(actor: typeof field, path: string, body?: unknown) {
    const token = await signSessionToken({
      userId: actor.id,
      role: actor.role,
      email: actor.email,
      name: actor.fullName
    });
    return new NextRequest("http://localhost" + path, {
      method: body === undefined ? "GET" : "POST",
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

  const payload = (holeNumber: string, meters: number) => ({
    date: "2025-02-03",
    projectId: project.id,
    rigId: rig.id,
    holeNumber,
    areaLocation: "QA Site",
    fromMeter: 0,
    toMeter: meters,
    workHours: 2,
    billableLines: [{ itemCode: rate.itemCode, unit: rate.unit, quantity: meters }]
  });

  const fieldPost = await call(
    POST(await request(field, "/api/drilling-reports", payload("WL-F", 10))),
    201,
    "field POST"
  );
  assertNoMoneyKeys(fieldPost, "field POST 201");
  const staffPost = await call(
    POST(await request(staff, "/api/drilling-reports", payload("WL-S", 8))),
    201,
    "staff POST"
  );
  assertNoMoneyKeys(staffPost, "staff POST 201");
  const officePost = await call(
    POST(await request(office, "/api/drilling-reports", payload("WL-O", 12))),
    201,
    "office POST"
  );
  assert.equal(typeof officePost.calculatedBillableAmount, "number", "office POST keeps calculatedBillableAmount");
  assert.equal(typeof officePost.data.billableAmount, "number", "office POST keeps data.billableAmount");
  assert.equal(officePost.data.project.contractRatePerM, 85);
  assert.equal(typeof officePost.stats.billableActivity, "number", "office POST keeps stats.billableActivity");
  assert.ok(officePost.calculatedBillableAmount > 0, "office POST billable is a real amount");
  assert.ok(officePost.data.billableAmount > 0, "office POST data.billableAmount is a real amount");

  const item = await prisma.inventoryItem.create({
    data: {
      name: "Prod Leak Bit",
      sku: "PL-LEAK-BIT",
      category: "SPARE_PARTS",
      quantityInStock: 10,
      unitCost: 25,
      locationId: location.id
    }
  });
  const expense = await prisma.expense.create({
    data: {
      date: new Date("2025-02-03"),
      amount: 50,
      category: "Spare Parts",
      entrySource: "INVENTORY",
      approvalStatus: "APPROVED",
      enteredByUserId: field.id,
      submittedAt: new Date("2025-02-03"),
      projectId: project.id,
      rigId: rig.id,
      clientId: client.id
    }
  });
  await prisma.inventoryMovement.create({
    data: {
      itemId: item.id,
      movementType: "OUT",
      contextType: "DRILLING_REPORT",
      quantity: 2,
      unitCost: 25,
      totalCost: 50,
      date: new Date("2025-02-03"),
      drillReportId: fieldPost.data.id,
      expenseId: expense.id,
      projectId: project.id,
      rigId: rig.id,
      clientId: client.id,
      locationFromId: location.id,
      performedByUserId: field.id
    }
  });

  const fieldGet = await call(GET(await request(field, "/api/drilling-reports")), 200, "field GET");
  assertNoMoneyKeys(fieldGet, "field GET");
  const staffGet = await call(GET(await request(staff, "/api/drilling-reports")), 200, "staff GET");
  assertNoMoneyKeys(staffGet, "staff GET");
  const officeGet = await call(GET(await request(office, "/api/drilling-reports")), 200, "office GET");
  const officeRow = (officeGet.data as Array<{
    id: string;
    billableAmount: number;
    project: { contractRatePerM: number };
    inventoryMovements: Array<{ totalCost: number; expense: { amount: number } }>;
  }>).find((row) => row.id === fieldPost.data.id);
  assert.ok(officeRow, "office GET includes the field report");
  assert.equal(typeof officeRow.billableAmount, "number");
  assert.ok(officeRow.billableAmount > 0);
  assert.equal(officeRow.project.contractRatePerM, 85);
  assert.equal(officeRow.inventoryMovements[0].totalCost, 50);
  assert.equal(officeRow.inventoryMovements[0].expense.amount, 50);
  assert.equal(typeof officeGet.stats.billableActivity, "number");
  const fieldRow = (fieldGet.data as Array<{
    id: string;
    totalMetersDrilled: number;
    holeNumber: string;
    approvalStatus: string;
    workHours: number;
  }>).find((row) => row.id === fieldPost.data.id);
  assert.ok(fieldRow, "field GET includes the field report");
  assert.equal(fieldRow.totalMetersDrilled, 10);
  assert.equal(fieldRow.holeNumber, "WL-F");
  assert.equal(fieldRow.approvalStatus, "SUBMITTED");
  assert.equal(fieldRow.workHours, 2);

  console.log("Prod drilling-reports money leak test passed: Field/Staff GET and POST 201 omit money keys; Office keeps them.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
