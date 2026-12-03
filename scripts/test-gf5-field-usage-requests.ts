// GF-5 / Field usage requests (Jason, 2026-12-01 19:28 CST): Field may create a stock usage request
// for a project they are assigned to, gets 403 elsewhere, never approves, and gains no inventory view.
import assert from "node:assert/strict";
import { openGf5TestDb } from "./lib/gf5-route-test-harness";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

async function main() {
  const { prisma, user, request, call, params, baseFixtures } = await openGf5TestDb();
  const usage = await import("../src/app/api/inventory/usage-requests/route");
  const usageStatus = await import("../src/app/api/inventory/usage-requests/[requestId]/status/route");
  const items = await import("../src/app/api/inventory/items/route");
  const consumables = await import("../src/app/api/drilling-reports/consumables/route");
  try {
    const [office, field, rosterField, otherField] = await Promise.all([
      user("OFFICE"), user("FIELD"), user("FIELD", "roster"), user("FIELD", "other")
    ]);
    const { client, rig, project, location } = await baseFixtures();
    const otherRig = await prisma.rig.create({ data: { rigCode: "GF5-RIG-2", serialNumber: "GF5-RIG-2", model: "QA", status: "ACTIVE" } });
    const otherProject = await prisma.project.create({
      data: { name: "GF5 Other Project", clientId: client.id, assignedRigId: otherRig.id, location: "Elsewhere", startDate: new Date("2025-01-01"), status: "ACTIVE" }
    });
    const item = await prisma.inventoryItem.create({ data: {
      name: "GF5 Core Tray", sku: "GF5-TRAY", category: "CONSUMABLES", quantityInStock: 10, unitCost: 12, locationId: location.id
    } });
    const zeroStockItem = await prisma.inventoryItem.create({ data: {
      name: "GF5 Sample Bag", sku: "GF5-BAG", category: "CONSUMABLES", quantityInStock: 0, unitCost: 1, locationId: location.id
    } });
    // Assignment: one via "Current assignment" (rig code), one via the project's crew roster.
    await prisma.user.update({ where: { id: field.id }, data: { currentAssignment: rig.rigCode } });
    await prisma.projectOperatingCostPlan.create({ data: {
      projectId: project.id, kind: "CREW_PAY", label: "Driller", employeeId: rosterField.id, crewJob: "Driller",
      amountCents: 100, cadence: "MONTHLY", startsOn: new Date("2025-01-01")
    } });
    const consumablesUrl = `/api/drilling-reports/consumables?projectId=${project.id}`;
    const emptyPool = await call(consumables.GET(await request(`${consumablesUrl}&includeZeroAvailable=1`, field)), 200, "pool before first request");
    assert.deepEqual(emptyPool.data, []);
    const catalog = await call(consumables.GET(await request(`${consumablesUrl}&includeZeroAvailable=1&includeCatalog=1`, field)), 200, "assigned field lists catalog");
    assert.deepEqual(
      catalog.data.map(({ itemId, stockOnHand, availableNow }: { itemId: string; stockOnHand: number; availableNow: number }) =>
        ({ itemId, stockOnHand, availableNow })),
      [
        { itemId: item.id, stockOnHand: 10, availableNow: 0 },
        { itemId: zeroStockItem.id, stockOnHand: 0, availableNow: 0 }
      ]
    );
    await call(consumables.GET(await request(`${consumablesUrl}&includeCatalog=1`, otherField)), 403, "unassigned field lists catalog");

    const body = (projectId: string, rigId: string, extra: object = {}) => ({
      reasonType: "DRILLING_REPORT", projectId, rigId, itemId: item.id, quantity: 2, reasonDetails: "GF5 running low", ...extra
    });
    const create = async (actor: typeof field, payload: object, code: number, label: string) =>
      call(usage.POST(await request("/api/inventory/usage-requests", actor, payload)), code, label);

    // Assigned project: 201 (both assignment kinds); unassigned project: 403; no-assignment Field: 403.
    const created = await create(field, body(project.id, rig.id), 201, "field creates on assigned project");
    assert.equal(created.data.status, "SUBMITTED");
    await create(rosterField, body(project.id, rig.id), 201, "roster field creates on assigned project");
    await create(field, body(otherProject.id, otherRig.id), 403, "field on unassigned project");
    await create(otherField, body(project.id, rig.id), 403, "unassigned field");
    await create(field, { ...body(project.id, rig.id), reasonType: "MAINTENANCE", projectId: undefined }, 403, "field maintenance usage");
    await create(field, { ...body(project.id, rig.id), projectId: undefined }, 403, "field without project");
    assert.equal(await prisma.inventoryUsageRequest.count(), 2);

    // Field still cannot approve (own or anyone's), and stock does not move.
    const ctx = params({ requestId: created.data.id });
    await call(usageStatus.POST(await request(`/api/inventory/usage-requests/${created.data.id}/status`, field, { action: "approve" }), ctx), 403, "field approves own");
    await call(usageStatus.POST(await request(`/api/inventory/usage-requests/${created.data.id}/status`, rosterField, { action: "approve" }), ctx), 403, "field approves other");
    assert.equal((await prisma.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).quantityInStock, 10);
    // Field gains no general inventory view.
    await call(usage.GET(await request("/api/inventory/usage-requests", field)), 403, "field lists usage requests");
    await call(items.GET(await request("/api/inventory/items", field)), 403, "field lists inventory items");
    // Office approves as before.
    await call(usageStatus.POST(await request(`/api/inventory/usage-requests/${created.data.id}/status`, office, { action: "approve" }), ctx), 200, "office approves");
    // The drilling report picker can list the project's items that ran out (and only those).
    await prisma.inventoryItem.update({ where: { id: item.id }, data: { quantityInStock: 0 } });
    const pool = await call(consumables.GET(await request(`/api/drilling-reports/consumables?projectId=${project.id}&includeZeroAvailable=1`, field)), 200, "pool incl. zero");
    assert.deepEqual(pool.data.map((row: { itemId: string }) => row.itemId), [item.id]);
    const available = await call(consumables.GET(await request(`/api/drilling-reports/consumables?projectId=${project.id}`, field)), 200, "pool default");
    assert.equal(available.data.length, 0);
    console.log("GF-5 field usage requests passed: Field creates on assigned projects only, 403 elsewhere, cannot approve, no inventory list access.");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
