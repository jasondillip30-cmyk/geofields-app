// Wave 1 money leak (Sentinel F4/F5 at 4899834): GET and non-offline POST /api/drilling-reports
// must omit billableAmount, calculatedBillableAmount, billableActivity, contractRatePerM,
// movement totalCost, and nested expense amount when the session lacks finance:view.
// Field and Staff never receive those keys (omitted, not null). A finance:view role still receives them.
import assert from "node:assert/strict";
import { openGf5TestDb } from "./lib/gf5-route-test-harness";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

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
  const { prisma, user, request, call, baseFixtures } = await openGf5TestDb();
  const reports = await import("../src/app/api/drilling-reports/route");
  try {
    const [office, field, staff] = await Promise.all([user("OFFICE"), user("FIELD"), user("STAFF")]);
    const { client, project, rig, rate, location } = await baseFixtures();
    await prisma.project.update({ where: { id: project.id }, data: { contractRatePerM: 85 } });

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

    // Non-offline POST 201: Field and Staff must not receive money keys; Office (finance:view) still does.
    const fieldPost = await call(
      reports.POST(await request("/api/drilling-reports", field, payload("WL-F", 10))),
      201,
      "field POST"
    );
    assertNoMoneyKeys(fieldPost, "field POST 201");
    const staffPost = await call(
      reports.POST(await request("/api/drilling-reports", staff, payload("WL-S", 8))),
      201,
      "staff POST"
    );
    assertNoMoneyKeys(staffPost, "staff POST 201");
    const officePost = await call(
      reports.POST(await request("/api/drilling-reports", office, payload("WL-O", 12))),
      201,
      "office POST"
    );
    assert.equal(typeof officePost.calculatedBillableAmount, "number", "office POST keeps calculatedBillableAmount");
    assert.equal(typeof officePost.data.billableAmount, "number", "office POST keeps data.billableAmount");
    assert.equal(officePost.data.project.contractRatePerM, 85);
    assert.equal(typeof officePost.stats.billableActivity, "number", "office POST keeps stats.billableActivity");
    assert.ok(officePost.calculatedBillableAmount > 0, "office POST billable is a real amount");
    assert.ok(officePost.data.billableAmount > 0, "office POST data.billableAmount is a real amount");

    // Attach a stock-out and expense to the Field report so GET can expose nested totalCost / amount.
    const item = await prisma.inventoryItem.create({
      data: {
        name: "Wave1 Leak Bit",
        sku: "W1-LEAK-BIT",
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

    const fieldGet = await call(reports.GET(await request("/api/drilling-reports", field)), 200, "field GET");
    assertNoMoneyKeys(fieldGet, "field GET");
    const staffGet = await call(reports.GET(await request("/api/drilling-reports", staff)), 200, "staff GET");
    assertNoMoneyKeys(staffGet, "staff GET");
    const officeGet = await call(reports.GET(await request("/api/drilling-reports", office)), 200, "office GET");
    const officeRow = (officeGet.data as Array<{ id: string; billableAmount: number; project: { contractRatePerM: number }; inventoryMovements: Array<{ totalCost: number; expense: { amount: number } }>; totalMetersDrilled: number; holeNumber: string }>).find((row) => row.id === fieldPost.data.id);
    assert.ok(officeRow, "office GET includes the field report");
    assert.equal(typeof officeRow.billableAmount, "number");
    assert.ok(officeRow.billableAmount > 0);
    assert.equal(officeRow.project.contractRatePerM, 85);
    assert.equal(officeRow.inventoryMovements[0].totalCost, 50);
    assert.equal(officeRow.inventoryMovements[0].expense.amount, 50);
    assert.equal(typeof officeGet.stats.billableActivity, "number");
    // Operational fields and record counts stay for Field (not money).
    const fieldRow = (fieldGet.data as Array<{ id: string; totalMetersDrilled: number; holeNumber: string; approvalStatus: string; workHours: number }>).find((row) => row.id === fieldPost.data.id);
    assert.ok(fieldRow, "field GET includes the field report");
    assert.equal(fieldRow.totalMetersDrilled, 10);
    assert.equal(fieldRow.holeNumber, "WL-F");
    assert.equal(fieldRow.approvalStatus, "SUBMITTED");
    assert.equal(fieldRow.workHours, 2);
    assert.equal(typeof fieldGet.counts.total, "number");

    console.log("Wave 1 drilling-reports money leak test passed: Field/Staff GET and POST 201 omit money keys; Office keeps them.");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
