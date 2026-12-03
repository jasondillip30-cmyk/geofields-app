// Q12 (Jason, 2 Dec 2026 2:41 PM CST): other non-stock project spends (camp food, travel, misc.) use the
// project-service request with type "Other". A4 still holds: no receipt without a request.
// Disposable local Postgres only (geofields_gf7_*), synthetic data.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { SERVICE_TYPES, isServiceNoteRequired, isServiceRigRequired, serviceExpenseCategory } from "../src/lib/service-requisition";
import { openGf7TestDb } from "./lib/gf7-route-test-harness";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

const FILE = "/api/receipts/files/q12-owner/11111111-2222-4333-8444-555555555555.pdf";
process.env.RECEIPT_LOCAL_STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "q12-receipts-"));

async function main() {
  assert.ok((SERVICE_TYPES as readonly string[]).includes("OTHER"));
  assert.equal(serviceExpenseCategory("OTHER"), "Other");
  assert.equal(isServiceRigRequired("OTHER"), false);
  assert.equal(isServiceNoteRequired("OTHER"), true);
  assert.equal(isServiceNoteRequired("TRUCK_HIRE"), false);

  const { prisma, user, request, call, params, baseFixtures } = await openGf7TestDb();
  const requisitions = await import("../src/app/api/requisitions/route");
  const requisitionStatus = await import("../src/app/api/requisitions/[requisitionId]/status/route");
  const commit = await import("../src/app/api/inventory/receipt-intake/commit/route");
  try {
    const [manager, manager2, office, field] = await Promise.all([
      user("MANAGER"), user("MANAGER", "manager2"), user("OFFICE"), user("FIELD")
    ]);
    const { project } = await baseFixtures();
    const create = async (actor: typeof office, body: object, status: number, label: string) =>
      call(requisitions.POST(await request("/api/requisitions", actor, { type: "PROJECT_SERVICE", ...body })), status, label);
    const camp = { serviceType: "OTHER", serviceDate: "2025-03-04", projectId: project.id, requestedVendorName: "Q12 Camp Supplies",
      estimatedAmount: 200, estimateCurrency: "USD" };
    const post = async (actor: typeof office, body: object, status: number, label: string) =>
      call(commit.POST(await request("/api/inventory/receipt-intake/commit", actor, body)), status, label);
    const invoice = (requisitionId: string | undefined, receiptNumber: string) => ({
      ...(requisitionId ? { requisitionId } : {}),
      receiptType: "EXPENSE_ONLY", receiptPurpose: "BUSINESS_EXPENSE_ONLY", workflowType: "PROJECT_PURCHASE", createExpense: true,
      linkContext: { projectId: project.id, clientId: project.clientId },
      receipt: { url: FILE, fileName: "camp-food.pdf", supplierName: "Q12 Camp Supplies", receiptNumber, receiptDate: "2025-03-05", currency: "USD", total: 200 },
      lines: []
    });

    // Raising: same roles as other service requests; "Other" needs a short note; no rig needed.
    await create(field, { ...camp, notes: "Camp food" }, 403, "field raises other");
    await create(office, camp, 400, "other without a note");
    await create(office, { ...camp, notes: "x" }, 400, "other with a one-letter note");
    const created = (await create(office, { ...camp, notes: "Camp food for week 10" }, 201, "office raises other")).data;
    assert.equal(created.type, "PROJECT_SERVICE");
    assert.equal(created.service.serviceType, "OTHER");
    assert.equal(await prisma.expense.count(), 0, "a request is not a cost");

    // A4 still holds: a receipt with no request is refused.
    await post(manager, invoice(undefined, "Q12-NOREQ"), 400, "receipt without a request");
    await post(manager, invoice(created.id, "Q12-EARLY"), 409, "receipt before approval");

    // Approve (a Manager other than the requester) and post the invoice once, expense-only, category Other.
    await call(requisitionStatus.POST(await request(`/api/requisitions/${created.id}/status`, manager2, { action: "approve" }), params({ requisitionId: created.id })), 200, "manager2 approves");
    const posted = await post(manager, invoice(created.id, "Q12-INV-1"), 200, "manager posts camp food invoice");
    assert.equal(posted.data.movementCount, 0);
    const expense = await prisma.expense.findUniqueOrThrow({ where: { id: posted.data.expenseId } });
    assert.equal(expense.amount, 200);
    assert.equal(expense.category, "Other");
    assert.equal(expense.subcategory, "Other (camp food, travel, misc.)");
    assert.equal(expense.projectId, project.id);
    assert.equal(expense.rigId, null);
    assert.equal(await prisma.inventoryMovement.count(), 0);
    await post(manager, invoice(created.id, "Q12-INV-2"), 409, "repeat post");
    assert.equal(await prisma.expense.count(), 1);
    console.log("Q12 passed: 'Other' service request (note required, no rig) posts one expense-only cost in category Other; A4 still blocks receipts without a request.");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
