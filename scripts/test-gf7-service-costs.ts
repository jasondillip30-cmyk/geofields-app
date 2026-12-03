// GF-7 service costs (Bore spec, decisions 2026-12-01 19:55): Office/Manager/Admin raise a non-stock
// PROJECT_SERVICE request; a Manager/Admin other than the requester approves; the cost exists only
// when the invoice is posted as an expense-only receipt (no stock movement), once, with the rig kept.
import assert from "node:assert/strict";
import { buildReviewStateFromSubmission } from "../src/components/inventory/receipt-intake-review-state-builders";
import { evaluateSaveReadiness } from "../src/components/inventory/receipt-intake-save-readiness";
import {
  mapRequisitionTypeToReceiptClassification,
  mapRequisitionTypeToWorkflowChoice,
  resolveReceiptConfigForRequisitionType
} from "../src/components/inventory/receipt-intake-workflow-utils";
import { RECEIPT_SUBMISSION_REPORT_TYPE } from "../src/app/api/inventory/receipt-intake/commit/commit-types";
import { openGf7TestDb } from "./lib/gf7-route-test-harness";

import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

const FILE = "/api/receipts/files/gf7-owner/11111111-2222-4333-8444-555555555555.pdf";
process.env.RECEIPT_LOCAL_STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "gf7-receipts-"));

async function main() {
  for (const [type, classification, workflow, purpose, createExpense] of [
    ["PROJECT_SERVICE", "EXPENSE_ONLY", "PROJECT_PURCHASE", "BUSINESS_EXPENSE_ONLY", true],
    ["LIVE_PROJECT_PURCHASE", "INVENTORY_PURCHASE", "PROJECT_PURCHASE", "INVENTORY_AND_EXPENSE", true],
    ["INVENTORY_STOCK_UP", "INVENTORY_PURCHASE", "STOCK_PURCHASE", "INVENTORY_PURCHASE", false],
    ["MAINTENANCE_PURCHASE", "MAINTENANCE_LINKED_PURCHASE", "MAINTENANCE_PURCHASE", "INVENTORY_AND_EXPENSE", true]
  ] as const) {
    assert.equal(mapRequisitionTypeToReceiptClassification(type), classification);
    assert.equal(mapRequisitionTypeToWorkflowChoice(type), workflow);
    assert.deepEqual(resolveReceiptConfigForRequisitionType(type), { receiptPurpose: purpose, createExpense });
  }

  const { prisma, user, request, call, params, baseFixtures } = await openGf7TestDb();
  const requisitions = await import("../src/app/api/requisitions/route");
  const requisitionDetail = await import("../src/app/api/requisitions/[requisitionId]/route");
  const requisitionStatus = await import("../src/app/api/requisitions/[requisitionId]/status/route");
  const commit = await import("../src/app/api/inventory/receipt-intake/commit/route");
  const upload = await import("../src/app/api/requisitions/service-invoice-file/route");
  const { testSessionToken } = await import("./lib/test-sessions");
  try {
    const [admin, manager, manager2, office, mechanic, field] = await Promise.all([
      user("ADMIN"), user("MANAGER"), user("MANAGER", "manager2"), user("OFFICE"), user("MECHANIC"), user("FIELD")
    ]);
    const { project, rig, location } = await baseFixtures();
    const item = await prisma.inventoryItem.create({ data: {
      name: "GF7 Seal", sku: "GF7-SEAL", category: "SPARE_PARTS", quantityInStock: 5, unitCost: 10, locationId: location.id
    } });
    const counts = async () => ({
      expenses: await prisma.expense.count(), movements: await prisma.inventoryMovement.count(),
      stock: (await prisma.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).quantityInStock
    });
    const create = async (actor: typeof office, body: object, status: number, label: string) =>
      call(requisitions.POST(await request("/api/requisitions", actor, { type: "PROJECT_SERVICE", ...body })), status, label);
    const truck = { serviceType: "TRUCK_HIRE", serviceDate: "2025-02-10", projectId: project.id, rigId: rig.id,
      requestedVendorName: "GF7 Haulage", estimatedAmount: 1200, estimateCurrency: "USD", notes: "Move to pad B" };
    const decide = async (actor: typeof office, id: string, action: string, status: number, extra: object = {}) =>
      call(requisitionStatus.POST(await request(`/api/requisitions/${id}/status`, actor, { action, ...extra }), params({ requisitionId: id })), status, `${actor.role} ${action}`);
    const post = async (actor: typeof office, body: object, status: number, label: string) =>
      call(commit.POST(await request("/api/inventory/receipt-intake/commit", actor, body)), status, label);
    const invoice = (requisitionId: string, receiptNumber: string, over: Record<string, unknown> = {}, receipt: Record<string, unknown> = {}) => ({
      requisitionId, receiptType: "EXPENSE_ONLY", receiptPurpose: "BUSINESS_EXPENSE_ONLY", workflowType: "PROJECT_PURCHASE", createExpense: true,
      linkContext: { projectId: project.id, clientId: project.clientId, rigId: rig.id },
      receipt: { url: FILE, fileName: "invoice.pdf", supplierName: "GF7 Haulage", receiptNumber, receiptDate: "2025-02-11", currency: "USD", total: 1150, ...receipt },
      lines: [], ...over
    });

    // Invoice file upload: Office/Manager/Admin only, PDF or photo, size-capped, stored privately.
    const uploadAs = async (actor: typeof office | null, name: string, type: string, bytes: number) => {
      const form = new FormData();
      // Batch C #1: the stored file's own bytes are checked, so a "PDF" starts with %PDF-.
      const data = new Uint8Array(bytes).fill(1);
      if (name.endsWith(".pdf")) data.set(Buffer.from("%PDF-1.7"));
      form.set("file", new File([data], name, { type }));
      const token = actor ? await testSessionToken(actor.id) : null;
      return upload.POST(new NextRequest("http://localhost/api/requisitions/service-invoice-file", {
        method: "POST", body: form, headers: token ? { cookie: "gf_session=" + token } : {}
      }));
    };
    assert.equal((await uploadAs(null, "a.pdf", "application/pdf", 10)).status, 401);
    assert.equal((await uploadAs(field, "a.pdf", "application/pdf", 10)).status, 403);
    assert.equal((await uploadAs(mechanic, "a.pdf", "application/pdf", 10)).status, 403);
    assert.equal((await uploadAs(office, "a.exe", "application/x-msdownload", 10)).status, 415);
    assert.equal((await uploadAs(office, "big.pdf", "application/pdf", 4 * 1024 * 1024 + 1)).status, 413, "over 4 MB (block 7)");
    assert.equal((await uploadAs(office, "ok.pdf", "application/pdf", 4 * 1024 * 1024)).status, 201, "exactly 4 MB still fits");
    assert.equal((await uploadAs(office, "fake.jpg", "image/jpeg", 64)).status, 415, "declared a photo, bytes are not");
    const uploaded = await uploadAs(office, "truck-invoice.pdf", "application/pdf", 64);
    assert.equal(uploaded.status, 201);
    const uploadedBody = await uploaded.json();
    assert.match(uploadedBody.data.receiptUrl, new RegExp(`^/api/receipts/files/${office.id}/[0-9a-f-]{36}\\.pdf$`));
    assert.equal(uploadedBody.data.receiptFileName, "truck-invoice.pdf");

    // Who can raise one, and what is validated. Nothing is a cost.
    await create(field, truck, 403, "field raises");
    await create(mechanic, truck, 403, "mechanic raises");
    await create(office, { ...truck, rigId: undefined }, 400, "truck hire without rig");
    await create(office, { ...truck, serviceType: "CRANE_HIRE", rigId: undefined }, 400, "crane hire without rig");
    await create(office, { ...truck, serviceType: "BOGUS" }, 400, "unknown service type");
    await create(office, { ...truck, serviceDate: "10/02/2025" }, 400, "bad service date");
    await create(office, { ...truck, projectId: undefined }, 400, "no project");
    await create(office, { ...truck, estimateCurrency: "EUR" }, 400, "unsupported estimate currency");
    await create(office, { ...truck, estimatedAmount: -5 }, 400, "negative estimate");
    await create(office, { ...truck, litres: 50 }, 400, "litres on a non-fuel service");
    await create(office, { ...truck, projectId: "missing" }, 404, "unknown project");
    const closed = await prisma.project.create({ data: {
      name: "GF7 Closed Project", clientId: project.clientId, assignedRigId: rig.id, location: "QA", startDate: new Date("2024-01-01"),
      status: "COMPLETED", closedAt: new Date("2024-06-01")
    } });
    await create(office, { ...truck, projectId: closed.id }, 409, "closed project");
    assert.deepEqual(await counts(), { expenses: 0, movements: 0, stock: 5 });

    const first = (await create(office, truck, 201, "office raises truck hire")).data;
    assert.equal(first.type, "PROJECT_SERVICE");
    assert.equal(first.status, "SUBMITTED");
    assert.equal(first.service.serviceType, "TRUCK_HIRE");
    assert.equal(first.context.rigId, rig.id);
    assert.equal(first.totals.estimatedTotalCost, 1200);
    assert.deepEqual(await counts(), { expenses: 0, movements: 0, stock: 5 }); // a request is not a cost

    // Approval: never Office, never the requester (Manager or Admin included); a second Manager/Admin can.
    await decide(office, first.id, "approve", 403);
    await decide(field, first.id, "approve", 403);
    await decide(mechanic, first.id, "approve", 403);
    const managerOwn = (await create(manager, { ...truck, serviceType: "CRANE_HIRE" }, 201, "manager raises crane hire")).data;
    await decide(manager, managerOwn.id, "approve", 403);
    await decide(admin, managerOwn.id, "approve", 200);
    const adminOwn = (await create(admin, { ...truck, serviceType: "OTHER_SITE_SERVICE", rigId: undefined }, 201, "admin raises other service")).data;
    await decide(admin, adminOwn.id, "approve", 403);
    await decide(manager, adminOwn.id, "approve", 200);
    await decide(manager2, first.id, "reject", 400); // reason required
    await decide(manager2, first.id, "approve", 200);
    assert.deepEqual(await counts(), { expenses: 0, movements: 0, stock: 5 }); // approval is not a cost either

    // Posting guards. A4: no requisition at all is 400; a submitted/rejected one is 409.
    const rejected = (await create(office, truck, 201, "to reject")).data;
    await decide(manager, rejected.id, "reject", 200, { reason: "Not needed" });
    await post(manager, invoice(rejected.id, "GF7-REJ"), 409, "post on rejected");
    const submitted = (await create(office, truck, 201, "still submitted")).data;
    await post(manager, invoice(submitted.id, "GF7-SUB"), 409, "post on submitted");
    await post(manager, { ...invoice(first.id, "GF7-NOREQ"), requisitionId: undefined }, 400, "post without requisition");
    for (const actor of [mechanic, field]) {
      await post(actor, invoice(first.id, "GF7-ROLE"), 403, `${actor.role} posts a service invoice`);
    }
    await post(manager, invoice(first.id, "GF7-NOFILE", {}, { url: "" }), 400, "no invoice file");
    await post(manager, invoice(first.id, "GF7-BADFILE", {}, { url: "https://example.invalid/x.pdf" }), 400, "invoice file not in private storage");
    await post(manager, invoice(first.id, "GF7-NOSUP", {}, { supplierName: "" }), 400, "no supplier");
    await post(manager, invoice(first.id, "GF7-NODATE", {}, { receiptDate: "" }), 400, "no invoice date");
    await post(manager, invoice(first.id, "GF7-ZERO", {}, { total: 0 }), 400, "no actual amount");
    await post(manager, invoice(first.id, "GF7-ESTONLY", {}, { total: undefined }), 400, "estimate is not a cost");
    await post(manager, invoice(first.id, "GF7-STOCKLINE", { lines: [{ description: item.name, mode: "MATCH", selectedItemId: item.id, quantity: 1, unitPrice: 10 }] }), 400, "service request adding stock");
    await post(manager, invoice(first.id, "GF7-PURPOSE", { receiptPurpose: "EVIDENCE_ONLY" }), 400, "wrong purpose");
    await post(manager, invoice(first.id, "GF7-TYPE", { receiptType: "INVENTORY_PURCHASE", receiptPurpose: "INVENTORY_PURCHASE", workflowType: "STOCK_PURCHASE" }), 400, "wrong receipt type");
    await post(manager, invoice(first.id, "GF7-RIG", { linkContext: { projectId: project.id, clientId: project.clientId, rigId: (await prisma.rig.create({ data: { rigCode: "GF7-OTHER", serialNumber: "GF7-OTHER", model: "QA", status: "ACTIVE" } })).id } }), 400, "rig differs from the request");
    assert.deepEqual(await counts(), { expenses: 0, movements: 0, stock: 5 });

    // Concurrent Office posts queue exactly one invoice, with no cost until manager review.
    const officeInvoice = invoice(first.id, "", {}, {
      url: uploadedBody.data.receiptUrl, fileName: "truck-invoice.pdf"
    });
    const officeResponses = await Promise.all(Array.from({ length: 4 }, async () =>
      commit.POST(await request("/api/inventory/receipt-intake/commit", office, officeInvoice))
    ));
    assert.deepEqual(officeResponses.map((response) => response.status).sort(), [200, 409, 409, 409]);
    const pendingResponse = officeResponses.find((response) => response.ok);
    assert.ok(pendingResponse);
    const pending = await call(pendingResponse, 200, "office submits invoice");
    assert.equal(pending.data.submissionStatus, "PENDING_REVIEW");
    const duplicatePending = await post(office, officeInvoice, 409, "office repeats submission");
    assert.match(duplicatePending.message, /already waiting for a Manager/);
    const detail = await call(requisitionDetail.GET(
      await request(`/api/requisitions/${first.id}`, office),
      params({ requisitionId: first.id })
    ), 200, "read requisition after Office submission");
    assert.equal(detail.data.status, "APPROVED");
    assert.equal(detail.data.purchase.receiptSubmissionId, pending.data.submissionId);
    assert.equal(detail.data.purchase.postedAt, null);
    assert.equal(detail.data.purchase.expenseId, null);
    assert.deepEqual(await counts(), { expenses: 0, movements: 0, stock: 5 });
    const submissions = await prisma.summaryReport.findMany({ where: { reportType: RECEIPT_SUBMISSION_REPORT_TYPE } });
    const pendingInvoices = submissions.filter((row) => {
      const payload = JSON.parse(row.payloadJson);
      return payload.status === "SUBMITTED" && payload.submissionStatus === "PENDING_REVIEW" &&
        payload.draft.requisitionId === first.id;
    });
    assert.deepEqual(pendingInvoices.map((row) => row.id), [pending.data.submissionId]);

    // Approvals hydrates the submission without an initial requisition. A prefilled line must
    // remain expense-only even if its source included an inventory match.
    const submittedDraft = JSON.parse(pendingInvoices[0].payloadJson).draft;
    const review = buildReviewStateFromSubmission({
      submission: {
        id: pending.data.submissionId,
        status: "SUBMITTED",
        draft: {
          ...submittedDraft,
          lines: [{ description: "Truck hire", mode: "MATCH", selectedItemId: item.id, quantity: 1, unitPrice: 1150, lineTotal: 1150 }]
        }
      },
      initialRequisition: null,
      defaultClientId: "",
      defaultRigId: ""
    });
    assert.deepEqual(evaluateSaveReadiness(review, true), { ready: true, reasons: [] });
    const config = resolveReceiptConfigForRequisitionType(first.type);
    assert.equal(review.receiptPurpose, config.receiptPurpose);
    assert.equal(review.createExpense, config.createExpense);
    assert.equal(review.receiptClassification, mapRequisitionTypeToReceiptClassification(first.type));
    assert.equal(review.receiptWorkflowChoice, mapRequisitionTypeToWorkflowChoice(first.type));
    const lines = review.lines.map((line) => ({
      description: line.description,
      quantity: Number(line.quantity),
      unitPrice: Number(line.unitPrice),
      lineTotal: Number(line.lineTotal),
      mode: line.mode,
      selectedItemId: line.selectedItemId || null
    }));
    assert.deepEqual(lines.map(({ mode, selectedItemId }) => ({ mode, selectedItemId })), [
      { mode: "EXPENSE_ONLY", selectedItemId: null }
    ]);
    const finalizeBody = {
      ...officeInvoice,
      ...config,
      requisitionId: review.requisitionId,
      submissionId: pending.data.submissionId,
      receiptType: mapRequisitionTypeToReceiptClassification(first.type),
      workflowType: mapRequisitionTypeToWorkflowChoice(first.type),
      lines
    };
    const posted = await post(manager, finalizeBody, 200, "manager finalizes from Approvals");
    assert.equal(posted.data.requisitionStatus, "PURCHASE_COMPLETED");
    assert.equal(posted.data.movementCount, 0);
    const expense = await prisma.expense.findUniqueOrThrow({ where: { id: posted.data.expenseId } });
    assert.equal(expense.amount, 1150); // the invoice, not the 1,200 estimate
    assert.equal(expense.category, "Transport");
    assert.equal(expense.subcategory, "Truck hire (rig move)");
    assert.equal(expense.rigId, rig.id);
    assert.equal(expense.projectId, project.id);
    assert.equal(expense.approvalStatus, "APPROVED");
    assert.equal(expense.vendor, "GF7 Haulage");
    assert.equal(expense.receiptUrl, uploadedBody.data.receiptUrl);
    assert.equal(expense.receiptFileName, "truck-invoice.pdf");
    assert.deepEqual(await counts(), { expenses: 1, movements: 0, stock: 5 }); // no stock movement
    const completed = JSON.parse((await prisma.summaryReport.findUniqueOrThrow({ where: { id: first.id } })).payloadJson || "{}");
    assert.equal(completed.status, "PURCHASE_COMPLETED");
    assert.equal(completed.totals.actualPostedCost, 1150);
    assert.equal(completed.purchase.expenseId, expense.id);
    assert.equal(completed.service.serviceType, "TRUCK_HIRE"); // service details survive posting
    // Posting again never makes a second cost.
    await post(manager, invoice(first.id, "GF7-INV-1B"), 409, "repeat post");
    await post(manager, finalizeBody, 409, "repeat finalize");
    assert.equal(await prisma.expense.count(), 1);
    // Reopening a completed request is refused.
    await decide(manager2, first.id, "reopen", 409);

    // Crane hire -> Rentals, other service -> Transport (rig optional), fuel -> Fuel.
    const crane = await post(manager, invoice(managerOwn.id, "GF7-CRANE", {}, { total: 800 }), 200, "post crane hire");
    assert.equal((await prisma.expense.findUniqueOrThrow({ where: { id: crane.data.expenseId } })).category, "Rentals");
    assert.equal((await prisma.expense.findUniqueOrThrow({ where: { id: crane.data.expenseId } })).subcategory, "Crane hire");
    const other = await post(manager, invoice(adminOwn.id, "GF7-OTHER", { linkContext: { projectId: project.id, clientId: project.clientId } }, { total: 90 }), 200, "post other service without rig");
    const otherExpense = await prisma.expense.findUniqueOrThrow({ where: { id: other.data.expenseId } });
    assert.equal(otherExpense.category, "Transport");
    assert.equal(otherExpense.rigId, null);

    // TZS invoice: converted once to USD at the documented rate. Office cannot use a manual rate.
    const tzsRequest = (await create(office, { ...truck, serviceType: "CRANE_HIRE", estimatedAmount: 2_600_000, estimateCurrency: "TZS" }, 201, "tzs request")).data;
    assert.equal(tzsRequest.totals.estimatedTotalCost, 0); // a TZS estimate is never shown as dollars
    assert.equal(tzsRequest.service.estimateCurrency, "TZS");
    await decide(manager, tzsRequest.id, "approve", 200);
    const fx = { source: "MANUAL", receiptDate: "2025-02-11", rateDate: "2025-02-10", tzsPerUsd: 2600, reason: "GF7 documented rate" };
    await post(office, invoice(tzsRequest.id, "GF7-TZS-O", {}, { currency: "TZS", total: 2_600_000, fx }), 400, "office manual rate");
    await post(manager, invoice(tzsRequest.id, "GF7-TZS-NOFX", {}, { currency: "TZS", total: 2_600_000 }), 400, "tzs without a rate");
    const tzs = await post(manager, invoice(tzsRequest.id, "GF7-TZS", {}, { currency: "TZS", total: 2_600_000, fx }), 200, "manager posts tzs invoice");
    assert.equal((await prisma.expense.findUniqueOrThrow({ where: { id: tzs.data.expenseId } })).amount, 1000);
    await create(office, { ...truck, estimateCurrency: "TZS", estimatedAmount: 1, serviceType: "CRANE_HIRE", rigId: undefined }, 400, "crane without rig again");

    // A workshop stock-up request can't be posted through the service path, nor a service as stock.
    const stockUp = (await call(requisitions.POST(await request("/api/requisitions", office, {
      type: "INVENTORY_STOCK_UP", category: "Materials", stockLocationId: location.id,
      lineItems: [{ description: item.name, quantity: 1, estimatedUnitCost: 10 }]
    })), 201, "stock-up")).data;
    await decide(manager, stockUp.id, "approve", 200);
    await post(manager, invoice(stockUp.id, "GF7-STOCK-AS-SERVICE"), 400, "stock-up posted as expense-only");
    const spare = (await create(office, truck, 201, "spare service request")).data;
    await decide(manager, spare.id, "approve", 200);
    await post(manager, {
      requisitionId: spare.id, receiptType: "INVENTORY_PURCHASE", receiptPurpose: "INVENTORY_PURCHASE", workflowType: "STOCK_PURCHASE", createExpense: false,
      linkContext: { locationToId: location.id }, receipt: { supplierName: "S", receiptNumber: "GF7-AS-STOCK", receiptDate: "2025-02-11", currency: "USD", total: 10 },
      lines: [{ description: item.name, mode: "MATCH", selectedItemId: item.id, quantity: 1, unitPrice: 10 }]
    }, 400, "service posted as stock");
    assert.equal((await counts()).stock, 5);

    // Two people posting the same approved request at once produce one cost.
    const race = (await create(office, truck, 201, "race request")).data;
    await decide(manager2, race.id, "approve", 200);
    const results = await Promise.all([
      commit.POST(await request("/api/inventory/receipt-intake/commit", manager, invoice(race.id, "GF7-RACE-A", {}, { total: 500 }))),
      commit.POST(await request("/api/inventory/receipt-intake/commit", admin, invoice(race.id, "GF7-RACE-B", {}, { total: 510 })))
    ]);
    assert.deepEqual(results.map((response) => response.status).sort(), [200, 409]);
    assert.equal(await prisma.expense.count({ where: { notes: { contains: JSON.parse((await prisma.summaryReport.findUniqueOrThrow({ where: { id: race.id } })).payloadJson || "{}").requisitionCode } } }), 1);

    // Invoice differing from the estimate (higher or lower) needs no re-approval.
    const higher = (await create(office, truck, 201, "higher request")).data;
    await decide(manager, higher.id, "approve", 200);
    const bigger = await post(manager, invoice(higher.id, "GF7-HIGH", {}, { total: 1900 }), 200, "invoice above the estimate");
    assert.equal((await prisma.expense.findUniqueOrThrow({ where: { id: bigger.data.expenseId } })).amount, 1900);

    // Nothing here created billing: no invoice, no drilling billable line, no revenue.
    assert.equal(await prisma.projectInvoice.count(), 0);
    assert.equal(await prisma.drillReport.count(), 0);
    assert.equal(await prisma.inventoryMovement.count(), 0);
    console.log("GF-7 service costs passed: raise/approve/post rules, one cost per request, invoice (not estimate) recognised, rig kept, no stock, USD/TZS, race-safe.");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
