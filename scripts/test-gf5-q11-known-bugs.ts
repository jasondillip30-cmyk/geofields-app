// Q11 (Jason, 2 Dec 2026 2:41 PM CST): F-5 one pending receipt per purchase request; F-6 the server
// computes line totals; F-7 a request made at zero stock becomes issuable after an unlinked delivery.
// Route-level, disposable local Postgres only (geofields_gf5_*), synthetic data.
import assert from "node:assert/strict";
import { openGf5TestDb } from "./lib/gf5-route-test-harness";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

async function main() {
  const { prisma, user, request, call, params, baseFixtures } = await openGf5TestDb();
  const commit = await import("../src/app/api/inventory/receipt-intake/commit/route");
  const requisitions = await import("../src/app/api/requisitions/route");
  const requisitionStatus = await import("../src/app/api/requisitions/[requisitionId]/status/route");
  const usage = await import("../src/app/api/inventory/usage-requests/route");
  const usageStatus = await import("../src/app/api/inventory/usage-requests/[requestId]/status/route");
  try {
    const [manager, office, mechanic] = await Promise.all([user("MANAGER"), user("OFFICE"), user("MECHANIC")]);
    const { project, rig, location } = await baseFixtures();
    const item = await prisma.inventoryItem.create({ data: {
      name: "Q11 Seal", sku: "Q11-SEAL", category: "SPARE_PARTS", quantityInStock: 0, unitCost: 25, locationId: location.id
    } });
    const stock = async () => (await prisma.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).quantityInStock;
    const createRequisition = async (actor: typeof office, note: string, line: Record<string, unknown>) =>
      (await call(requisitions.POST(await request("/api/requisitions", actor, {
        type: "INVENTORY_STOCK_UP", category: "Materials", stockLocationId: location.id, notes: note, lineItems: [line]
      })), 201, "create requisition " + note)).data as { id: string; totals: { estimatedTotalCost: number }; lineItems: Array<{ estimatedTotalCost: number }> };
    const approve = async (id: string) =>
      call(requisitionStatus.POST(await request(`/api/requisitions/${id}/status`, manager, { action: "approve" }), params({ requisitionId: id })), 200, "approve " + id);
    const receipt = (requisitionId: string, receiptNumber: string, quantity: number) => ({
      requisitionId, receiptType: "INVENTORY_PURCHASE", receiptPurpose: "INVENTORY_PURCHASE", workflowType: "STOCK_PURCHASE", createExpense: false,
      receipt: { supplierName: "Q11 Supplier", receiptNumber, receiptDate: "2025-01-10", currency: "USD", total: quantity * 25 },
      linkContext: { locationToId: location.id },
      lines: [{ description: item.name, mode: "MATCH", selectedItemId: item.id, quantity, unitPrice: 25 }]
    });
    const post = async (actor: typeof office, body: object, status: number, label: string) =>
      call(commit.POST(await request("/api/inventory/receipt-intake/commit", actor, body)), status, label);

    // F-6: 4 x $25 typed as $1 is stored as $100.
    const typed = await createRequisition(office, "q11-f6", { description: item.name, quantity: 4, estimatedUnitCost: 25, estimatedTotalCost: 1 });
    assert.equal(typed.lineItems[0].estimatedTotalCost, 100, "line total is quantity x unit cost");
    assert.equal(typed.totals.estimatedTotalCost, 100, "request total is the sum of the computed lines");
    const stored = await prisma.summaryReport.findUniqueOrThrow({ where: { id: typed.id } });
    assert.equal(JSON.parse(stored.payloadJson).totals.estimatedTotalCost, 100);

    // F-7 setup: a usage request at zero stock waits for stock.
    const workshop = await prisma.mechanic.create({ data: { fullName: "Q11 Mechanic", specialization: "Rigs" } });
    const maintenance = await prisma.maintenanceRequest.create({ data: {
      mechanicId: workshop.id, requestCode: "Q11-MR-1", requestDate: new Date("2025-02-01"), rigId: rig.id, projectId: project.id, clientId: project.clientId,
      issueDescription: "Synthetic service", materialsNeeded: "Seal", urgency: "LOW", photoUrls: "[]", status: "IN_REPAIR"
    } });
    const waiting = (await call(usage.POST(await request("/api/inventory/usage-requests", mechanic, {
      reasonType: "MAINTENANCE", maintenanceRequestId: maintenance.id, projectId: project.id, rigId: rig.id,
      itemId: item.id, quantity: 3, reasonDetails: "Q11 zero-stock request"
    })), 201, "mechanic usage request at zero stock")).data as { id: string; status: string };
    assert.equal(waiting.status, "WAITING_FOR_STOCK");

    // F-5: Office submits the same receipt twice for one approved request; the second is refused.
    await approve(typed.id);
    const first = await post(office, receipt(typed.id, "Q11-RCPT", 4), 200, "office first receipt");
    assert.equal(first.data.submissionStatus, "PENDING_REVIEW");
    const second = await post(office, receipt(typed.id, "Q11-RCPT-2", 4), 409, "office second receipt for the same request");
    assert.match(String(second.message), /already waiting for review/);
    const pendingForRequest = (await prisma.summaryReport.findMany({ where: { reportType: { not: "PURCHASE_REQUISITION" } } }))
      .filter((row) => row.payloadJson.includes(typed.id));
    assert.equal(pendingForRequest.length, 1, "only one pending receipt per purchase request");
    assert.equal(await stock(), 0, "nothing posted before review");

    // Manager finalizes the one pending receipt. This delivery is NOT linked to the shortage request.
    const finalized = await post(manager, { ...receipt(typed.id, "Q11-RCPT", 4), submissionId: first.data.submissionId }, 200, "manager finalizes");
    assert.equal(finalized.data.submissionStatus, "FINALIZED");
    assert.equal(await stock(), 4);

    // F-7: the waiting request became ready to issue, and Office can issue it.
    const promoted = await prisma.inventoryUsageRequest.findUniqueOrThrow({ where: { id: waiting.id } });
    assert.equal(promoted.status, "READY_TO_ISSUE", "unlinked delivery makes the waiting request issuable");
    await call(usageStatus.POST(await request(`/api/inventory/usage-requests/${waiting.id}/status`, office, { action: "issue", note: "Q11" }), params({ requestId: waiting.id })), 200, "office issues");
    assert.equal(await stock(), 1);

    // F-7 at action time: stock that arrived some other way (here set directly) also unblocks the request.
    const waiting2 = (await call(usage.POST(await request("/api/inventory/usage-requests", mechanic, {
      reasonType: "MAINTENANCE", maintenanceRequestId: maintenance.id, projectId: project.id, rigId: rig.id,
      itemId: item.id, quantity: 5, reasonDetails: "Q11 second zero-stock request"
    })), 201, "second usage request short of stock")).data as { id: string; status: string };
    assert.equal(waiting2.status, "WAITING_FOR_STOCK");
    await call(usageStatus.POST(await request(`/api/inventory/usage-requests/${waiting2.id}/status`, office, { action: "issue", note: "Q11" }), params({ requestId: waiting2.id })), 409, "still short: not issuable");
    await prisma.inventoryItem.update({ where: { id: item.id }, data: { quantityInStock: 6 } });
    await call(usageStatus.POST(await request(`/api/inventory/usage-requests/${waiting2.id}/status`, office, { action: "issue", note: "Q11" }), params({ requestId: waiting2.id })), 200, "issuable once stock is in");
    assert.equal(await stock(), 1);

    console.log("Q11 passed: F-5 one pending receipt per request, F-6 server line totals, F-7 waiting requests become issuable after any delivery.");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
