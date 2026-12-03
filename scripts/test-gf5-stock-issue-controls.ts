// GF-5 / Bore P1-2 (C1) + P1-3 (A3): raw stock IN/OUT through POST /api/inventory/movements is closed;
// stock leaves only through an Office-approved usage request; Office may approve its own request.
import assert from "node:assert/strict";
import { openGf5TestDb } from "./lib/gf5-route-test-harness";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

async function main() {
  const { prisma, user, request, call, params, baseFixtures } = await openGf5TestDb();
  const movements = await import("../src/app/api/inventory/movements/route");
  const usage = await import("../src/app/api/inventory/usage-requests/route");
  const usageStatus = await import("../src/app/api/inventory/usage-requests/[requestId]/status/route");
  try {
    const [admin, manager, office, mechanic, field, staff] = await Promise.all([
      user("ADMIN"), user("MANAGER"), user("OFFICE"), user("MECHANIC"), user("FIELD"), user("STAFF")
    ]);
    const { project, rig, location } = await baseFixtures();
    const item = await prisma.inventoryItem.create({ data: {
      name: "GF5 RC Bit", sku: "GF5-BIT", category: "DRILLING", quantityInStock: 42, unitCost: 100, locationId: location.id
    } });
    const otherLocation = await prisma.inventoryLocation.create({ data: { name: "GF5 Yard" } });
    const workshop = await prisma.mechanic.create({ data: { fullName: "GF5 Mechanic", specialization: "Rigs" } });
    const maintenance = await prisma.maintenanceRequest.create({ data: {
      requestCode: "GF5-MR-1", requestDate: new Date("2025-02-01"), rigId: rig.id, projectId: project.id, clientId: project.clientId,
      mechanicId: workshop.id, issueDescription: "Synthetic service", materialsNeeded: "Bit", urgency: "LOW", photoUrls: "[]", status: "IN_REPAIR"
    } });
    const stock = async () => (await prisma.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).quantityInStock;
    const move = async (actor: typeof admin, body: object, code: number, label: string) =>
      call(movements.POST(await request("/api/inventory/movements", actor, body)), code, label);

    // C1: Admin and Manager can no longer post raw OUT (with or without an expense) or raw IN.
    const raw = { itemId: item.id, quantity: 1, projectId: project.id, rigId: rig.id, createExpense: true };
    for (const actor of [admin, manager]) {
      await move(actor, { ...raw, movementType: "OUT" }, 400, `${actor.role} raw OUT + expense`);
      await move(actor, { ...raw, movementType: "OUT", createExpense: false }, 400, `${actor.role} raw OUT`);
      await move(actor, { ...raw, movementType: "IN", createExpense: false }, 400, `${actor.role} raw IN`);
      // Bore C3 / Scout C3 repro: a project- and maintenance-linked raw IN with an expense.
      await move(actor, { ...raw, movementType: "IN", quantity: 10, unitCost: 100, maintenanceRequestId: maintenance.id }, 400, `${actor.role} C3 maintenance-linked raw IN`);
      await move(actor, { itemId: item.id, quantity: 1, movementType: "TRANSFER", projectId: project.id, locationToId: otherLocation.id }, 400, `${actor.role} transfer charging a project`);
      await move(actor, { itemId: item.id, quantity: 1, movementType: "TRANSFER", createExpense: true, locationToId: otherLocation.id }, 400, `${actor.role} transfer with expense`);
    }
    for (const actor of [office, mechanic, field, staff]) {
      // No inventory:manage permission: refused before any movement logic.
      await move(actor, { ...raw, movementType: "OUT" }, 403, `${actor.role} raw OUT`);
    }
    assert.equal(await stock(), 42);
    assert.equal(await prisma.expense.count(), 0);
    assert.equal(await prisma.inventoryMovement.count(), 0);
    // Audited adjustment with a reason still works for Manager.
    await move(manager, { itemId: item.id, movementType: "ADJUSTMENT", quantity: -2, notes: "GF5 count correction" }, 201, "manager adjustment");
    assert.equal(await stock(), 40);
    assert.equal(await prisma.expense.count(), 0);

    // A3: Office creates a usage request and approves it itself: one OUT, one approved expense.
    const createUsage = async (actor: typeof office, quantity: number) => (await call(usage.POST(await request("/api/inventory/usage-requests", actor, {
      reasonType: "MAINTENANCE", maintenanceRequestId: maintenance.id, projectId: project.id, rigId: rig.id,
      itemId: item.id, quantity, reasonDetails: "GF5 synthetic usage"
    })), 201, `${actor.role} creates usage request`)).data as { id: string };
    const decide = async (actor: typeof office, id: string, action: string, code: number) =>
      call(usageStatus.POST(await request(`/api/inventory/usage-requests/${id}/status`, actor, { action, note: "GF5" }), params({ requestId: id })), code, `${actor.role} ${action} usage`);
    const own = await createUsage(office, 8);
    for (const actor of [admin, manager, mechanic, field, staff]) await decide(actor, own.id, "approve", 403);
    await decide(office, own.id, "approve", 200);
    await decide(office, own.id, "approve", 409);
    assert.equal(await stock(), 32);
    const outs = await prisma.inventoryMovement.findMany({ where: { itemId: item.id, movementType: "OUT" } });
    assert.equal(outs.length, 1);
    const expenses = await prisma.expense.findMany();
    assert.equal(expenses.length, 1);
    assert.equal(expenses[0].approvalStatus, "APPROVED");
    assert.equal(expenses[0].amount, 800);

    // A mechanic's request: the mechanic cannot approve their own; Office can.
    const mechanicRequest = await createUsage(mechanic, 1);
    await decide(mechanic, mechanicRequest.id, "approve", 403);
    await decide(office, mechanicRequest.id, "approve", 200);
    assert.equal(await stock(), 31);
    console.log("GF-5 stock issue passed: raw IN/OUT closed for every role; adjustments still audited; Office usage approval (own included) posts exactly one OUT + one expense.");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
