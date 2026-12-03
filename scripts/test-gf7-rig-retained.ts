// GF-7 gap b (Bore): a project-purchase receipt must keep the rig on the posted expense.
// Before GF-7 the commit dropped rigId for workflowType PROJECT_PURCHASE, so rig views lost the cost.
// Uses an approved legacy LIVE_PROJECT_PURCHASE requisition written directly (new ones can't be created).
import assert from "node:assert/strict";
import { openGf7TestDb } from "./lib/gf7-route-test-harness";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

async function main() {
  const { prisma, user, request, call, baseFixtures } = await openGf7TestDb();
  const commit = await import("../src/app/api/inventory/receipt-intake/commit/route");
  try {
    const manager = await user("MANAGER");
    const { project, rig, location } = await baseFixtures();
    const item = await prisma.inventoryItem.create({ data: {
      name: "GF7 Hose", sku: "GF7-HOSE", category: "SPARE_PARTS", quantityInStock: 0, unitCost: 10, locationId: location.id
    } });
    const legacyRequisition = async (code: string, withRig: boolean) => (await prisma.summaryReport.create({ data: {
      reportType: "PURCHASE_REQUISITION", reportDate: new Date(), clientId: project.clientId, projectId: project.id,
      payloadJson: JSON.stringify({
        schemaVersion: 1, requisitionCode: code, type: "LIVE_PROJECT_PURCHASE", status: "APPROVED",
        liveProjectSpendType: "NORMAL_EXPENSE", category: "Materials", subcategory: null, categoryId: null, subcategoryId: null,
        requestedVendorId: null, requestedVendorName: null, notes: null, submittedAt: new Date().toISOString(),
        submittedBy: { userId: manager.id, name: "GF7 submitter", role: "OFFICE" },
        approval: { approvedAt: new Date().toISOString(), approvedBy: { userId: manager.id, name: "GF7 approver", role: "MANAGER" }, rejectedAt: null, rejectedBy: null, rejectionReason: null, lineItemMode: "FULL_ONLY" },
        context: { clientId: project.clientId, projectId: project.id, rigId: withRig ? rig.id : null, maintenanceRequestId: null, breakdownReportId: null },
        lineItems: [{ id: "l1", description: item.name, quantity: 2, estimatedUnitCost: 10, estimatedTotalCost: 20, notes: null }],
        totals: { estimatedTotalCost: 20, approvedTotalCost: 20, actualPostedCost: 0 },
        purchase: { receiptSubmissionId: null, receiptNumber: null, supplierName: null, expenseId: null, movementCount: 0, postedAt: null }
      })
    } })).id;
    const body = (requisitionId: string, receiptNumber: string, rigId: string | null) => ({
      requisitionId, receiptType: "INVENTORY_PURCHASE", receiptPurpose: "INVENTORY_AND_EXPENSE", workflowType: "PROJECT_PURCHASE", createExpense: true,
      linkContext: { projectId: project.id, clientId: project.clientId, rigId },
      receipt: { supplierName: "GF7 Supplier", receiptNumber, receiptDate: "2025-01-10", currency: "USD", total: 20 },
      lines: [{ description: item.name, mode: "MATCH", selectedItemId: item.id, quantity: 2, unitPrice: 10 }]
    });

    // Rig supplied on the receipt: kept on the expense and the movement.
    const withRig = await legacyRequisition("REQ-GF7-RIG", false);
    const first = await call(commit.POST(await request("/api/inventory/receipt-intake/commit", manager, body(withRig, "GF7-RIG-1", rig.id))), 200, "project purchase with rig");
    const expense = await prisma.expense.findUniqueOrThrow({ where: { id: first.data.expenseId } });
    assert.equal(expense.rigId, rig.id, "gap b: the rig must be retained on the project-purchase expense");
    assert.equal(expense.projectId, project.id);
    const movement = await prisma.inventoryMovement.findFirstOrThrow({ where: { expenseId: expense.id } });
    assert.equal(movement.rigId, rig.id);

    // Rig carried by the requisition context only: still retained.
    const fromRequisition = await legacyRequisition("REQ-GF7-RIG2", true);
    const second = await call(commit.POST(await request("/api/inventory/receipt-intake/commit", manager, body(fromRequisition, "GF7-RIG-2", null))), 200, "project purchase, rig from requisition");
    assert.equal((await prisma.expense.findUniqueOrThrow({ where: { id: second.data.expenseId } })).rigId, rig.id);

    // No rig anywhere: stays null (nothing invented).
    const noRig = await legacyRequisition("REQ-GF7-NORIG", false);
    const third = await call(commit.POST(await request("/api/inventory/receipt-intake/commit", manager, body(noRig, "GF7-RIG-3", null))), 200, "project purchase without rig");
    assert.equal((await prisma.expense.findUniqueOrThrow({ where: { id: third.data.expenseId } })).rigId, null);

    // A rig that contradicts the requisition is still rejected.
    const otherRig = await prisma.rig.create({ data: { rigCode: "GF7-RIG-OTHER", serialNumber: "GF7-RIG-OTHER", model: "QA", status: "ACTIVE" } });
    const mismatch = await legacyRequisition("REQ-GF7-MISMATCH", true);
    await call(commit.POST(await request("/api/inventory/receipt-intake/commit", manager, body(mismatch, "GF7-RIG-4", otherRig.id))), 400, "rig mismatch");
    console.log("GF-7 gap b passed: project-purchase expenses keep the rig (receipt rig, requisition rig), null stays null, mismatched rig still 400.");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
