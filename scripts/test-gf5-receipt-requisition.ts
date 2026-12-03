// GF-5 / Bore P0-2 + owner decision A4: no receipt is posted or queued without a purchase
// requisition, for every role; unapproved requisitions stay 409; approved ones post once.
import assert from "node:assert/strict";
import { openGf5TestDb } from "./lib/gf5-route-test-harness";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

async function main() {
  const { prisma, user, request, call, params, baseFixtures } = await openGf5TestDb();
  const commit = await import("../src/app/api/inventory/receipt-intake/commit/route");
  const requisitions = await import("../src/app/api/requisitions/route");
  const requisitionStatus = await import("../src/app/api/requisitions/[requisitionId]/status/route");
  try {
    const [admin, manager, manager2, office, mechanic] = await Promise.all([
      user("ADMIN"), user("MANAGER"), user("MANAGER", "manager2"), user("OFFICE"), user("MECHANIC")
    ]);
    const { project, location } = await baseFixtures();
    const item = await prisma.inventoryItem.create({ data: {
      name: "GF5 Seal", sku: "GF5-SEAL", category: "SPARE_PARTS", quantityInStock: 0, unitCost: 25, locationId: location.id
    } });
    const createRequisition = async (actor: typeof office, note: string) => (await call(requisitions.POST(await request("/api/requisitions", actor, {
      type: "INVENTORY_STOCK_UP", category: "Materials", stockLocationId: location.id, notes: note,
      lineItems: [{ description: item.name, quantity: 4, estimatedUnitCost: 25 }]
    })), 201, "create requisition " + note)).data.id as string;
    const decide = async (actor: typeof office, id: string, action: string, status: number, extra: object = {}) =>
      call(requisitionStatus.POST(await request(`/api/requisitions/${id}/status`, actor, { action, ...extra }), params({ requisitionId: id })), status, `${actor.role} ${action} ${id}`);
    const stockReceipt = (requisitionId: string | undefined, receiptNumber: string) => ({
      ...(requisitionId ? { requisitionId } : {}),
      receiptType: "INVENTORY_PURCHASE", receiptPurpose: "INVENTORY_PURCHASE", workflowType: "STOCK_PURCHASE", createExpense: false,
      receipt: { supplierName: "GF5 Supplier", receiptNumber, receiptDate: "2025-01-10", currency: "USD", total: 100 },
      linkContext: { locationToId: location.id },
      lines: [{ description: item.name, mode: "MATCH", selectedItemId: item.id, quantity: 4, unitPrice: 25 }]
    });
    const expenseOnly = (requisitionId: string | undefined, receiptNumber: string) => ({
      ...(requisitionId ? { requisitionId } : {}),
      receiptType: "EXPENSE_ONLY", receiptPurpose: "BUSINESS_EXPENSE_ONLY", createExpense: true, expenseOnlyCategory: "MISC",
      workflowType: "PROJECT_PURCHASE", linkContext: { projectId: project.id, clientId: project.clientId },
      receipt: { supplierName: "GF5 Supplier", receiptNumber, receiptDate: "2025-01-10", currency: "USD", total: 40 }, lines: []
    });
    const post = async (actor: typeof office, body: object, status: number, label: string) =>
      call(commit.POST(await request("/api/inventory/receipt-intake/commit", actor, body)), status, label);
    const counts = async () => ({
      movements: await prisma.inventoryMovement.count(), expenses: await prisma.expense.count(),
      submissions: await prisma.summaryReport.count({ where: { reportType: { not: "PURCHASE_REQUISITION" } } })
    });

    // No requisition: 400 for every role and receipt type, nothing written.
    const before = await counts();
    for (const actor of [admin, manager, office, mechanic]) {
      await post(actor, stockReceipt(undefined, "GF5-NOREQ-" + actor.role), 400, `${actor.role} stock receipt without requisition`);
      await post(actor, expenseOnly(undefined, "GF5-NOREQ-EXP-" + actor.role), 400, `${actor.role} expense receipt without requisition`);
    }
    assert.deepEqual(await counts(), before);
    assert.equal((await prisma.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).quantityInStock, 0);

    // Submitted (not approved) and rejected requisitions: 409, nothing posted.
    const submitted = await createRequisition(office, "gf5-submitted");
    await post(manager, stockReceipt(submitted, "GF5-SUB"), 409, "manager receipt on submitted requisition");
    await post(office, stockReceipt(submitted, "GF5-SUB-O"), 409, "office receipt on submitted requisition");
    const rejected = await createRequisition(office, "gf5-rejected");
    await decide(manager, rejected, "reject", 200, { reason: "Not needed" });
    await post(manager, stockReceipt(rejected, "GF5-REJ"), 409, "manager receipt on rejected requisition");
    assert.deepEqual(await counts(), before);

    // A2 is unchanged: a requester can never review their own requisition, Admin is no override.
    const own = await createRequisition(manager, "gf5-own");
    await decide(manager, own, "approve", 403);
    await decide(admin, own, "approve", 403);
    await decide(office, own, "approve", 403);
    await decide(manager2, own, "approve", 200);

    // Approved requisition: Manager posts once; a retry is 409 and stock moves once.
    const posted = await post(manager, stockReceipt(own, "GF5-OK"), 200, "manager receipt on approved requisition");
    assert.equal(posted.data.requisitionStatus, "PURCHASE_COMPLETED");
    await post(manager, stockReceipt(own, "GF5-OK"), 409, "repeat receipt");
    assert.equal((await prisma.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).quantityInStock, 4);
    assert.equal(await prisma.inventoryMovement.count({ where: { itemId: item.id, movementType: "IN" } }), 1);

    // Office on an approved requisition: queued for manager review, nothing posted yet.
    const officeReq = await createRequisition(office, "gf5-office");
    await decide(manager, officeReq, "approve", 200);
    const pending = await post(office, stockReceipt(officeReq, "GF5-OFFICE"), 200, "office receipt on approved requisition");
    assert.equal(pending.data.submissionStatus, "PENDING_REVIEW");
    assert.equal((await prisma.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).quantityInStock, 4);
    const finalized = await post(manager, { ...stockReceipt(officeReq, "GF5-OFFICE"), submissionId: pending.data.submissionId }, 200, "manager finalizes office receipt");
    assert.equal(finalized.data.submissionStatus, "FINALIZED");
    assert.equal((await prisma.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).quantityInStock, 8);
    console.log("GF-5 receipts passed: no requisition = 400 for every role/type, unapproved = 409, approved posts once, Office queues for review, A2 self-approval still 403.");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
