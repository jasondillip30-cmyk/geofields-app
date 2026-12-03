import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import type { AuthSession } from "@/lib/auth/session-types";
import { SESSION_COOKIE_NAME } from "@/lib/auth/session-config";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

async function main() {
  const target = new URL(process.env.DATABASE_URL || "postgresql://invalid");
  assert.equal(process.env.GEOFIELDS_QA, "1");
  assert.deepEqual([target.protocol, target.hostname, target.port, target.pathname, target.username, target.search], [
    "postgresql:", "127.0.0.1", "55450", "/geofields_offline_test", "shiftqa", ""
  ], "Refusing to write outside the explicitly designated QA database.");
  process.env.AUTH_SECRET = randomBytes(32).toString("hex");
  const { prisma } = await import("@/lib/prisma");
  const { unscopedPrisma } = await import("@/lib/db/unscoped");
  const { signSessionToken } = await import("@/lib/auth/session");
  const { POST } = await import("@/app/api/inventory/receipt-intake/commit/route");
  const requisitions = await import("@/app/api/requisitions/route");
  const requisitionStatus = await import("@/app/api/requisitions/[requisitionId]/status/route");
  const [identity] = await unscopedPrisma.$queryRaw<Array<{ db: string; account: string }>>`
    SELECT current_database() AS db, current_user AS account
  `;
  assert.deepEqual(identity, { db: "geofields_offline_test", account: "shiftqa" });
  const [admin, mechanic, manager, project, location] = await Promise.all([
    prisma.user.findFirstOrThrow({ where: { role: "ADMIN", email: { endsWith: "@example.invalid" } } }),
    prisma.user.findFirstOrThrow({ where: { role: "MECHANIC", email: { endsWith: "@example.invalid" } } }),
    prisma.user.findFirstOrThrow({ where: { role: "MANAGER", isActive: true, email: { endsWith: "@example.invalid" } } }),
    prisma.project.findFirstOrThrow({ where: { name: "Offline QA Project" } }),
    prisma.inventoryLocation.findFirstOrThrow({ where: { name: { startsWith: "QA-Shortage-" } } })
  ]);
  async function routeRequest(path: string, actor: typeof admin, body?: object) {
    const token = await signSessionToken({ userId: actor.id, name: actor.fullName, email: actor.email, role: actor.role as AuthSession["role"], companyId: actor.companyId, sv: actor.sessionVersion });
    return new NextRequest("http://localhost" + path, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", cookie: `${SESSION_COOKIE_NAME}=${token}` },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
  }
  async function commit(body: object, actor: typeof admin, expected = 200) {
    const response = await POST(await routeRequest("/api/inventory/receipt-intake/commit", actor, body));
    const json = await response.json();
    assert.equal(response.status, expected, json.message);
    return json.data;
  }
  // A4: every receipt continues a Manager-approved requisition.
  async function approvedRequisition(note: string) {
    const created = await requisitions.POST(await routeRequest("/api/requisitions", admin, {
      type: "INVENTORY_STOCK_UP", category: "Materials", stockLocationId: location.id, notes: note,
      lineItems: [{ description: note, quantity: 1, estimatedUnitCost: 100 }]
    }));
    const createdJson = await created.json();
    assert.equal(created.status, 201, createdJson.message);
    const requisitionId: string = createdJson.data.id;
    const approved = await requisitionStatus.POST(
      await routeRequest(`/api/requisitions/${requisitionId}/status`, manager, { action: "approve" }),
      { params: Promise.resolve({ requisitionId }) }
    );
    assert.equal(approved.status, 200, (await approved.json()).message);
    return requisitionId;
  }
  try {
    const tag = `QA-FX-${randomUUID().slice(0, 8)}`;
    const receiptDate = "2026-10-04";
    const fx = { source: "MANUAL", receiptDate, rateDate: receiptDate, tzsPerUsd: 2500, reason: "Synthetic QA settlement rate" };
    const receipt = { supplierName: tag, receiptNumber: tag, receiptDate, currency: "TZS", total: 250000 };
    // A4: an expense-only receipt has no requisition to continue (new requisitions are workshop
    // stock-up and expect a stock receipt), so it is refused with or without a requisition.
    const expenseOnly = {
      receiptType: "EXPENSE_ONLY", receiptPurpose: "BUSINESS_EXPENSE_ONLY", createExpense: true, expenseOnlyCategory: "MISC",
      workflowType: "PROJECT_PURCHASE",
      linkContext: { projectId: project.id, clientId: project.clientId }, lines: []
    };
    await commit({ ...expenseOnly, receipt }, admin, 400);
    await commit({ ...expenseOnly, receipt }, mechanic, 400);
    await commit({ ...expenseOnly, requisitionId: await approvedRequisition(tag + "-expense-only"), receipt }, admin, 400);
    assert.equal(await prisma.expense.count({ where: { receiptNumber: tag } }), 0);

    // Currency rules on a stock receipt that continues an approved requisition.
    const stockLine = (suffix: string, unitPrice = 250000) => [{ id: "synthetic-line-" + suffix, description: tag + suffix, quantity: 1, unitPrice, mode: "NEW",
      selectedCategory: "CONSUMABLES", newItem: { name: tag + suffix, sku: tag + suffix, category: "CONSUMABLES" } }];
    const direct = {
      requisitionId: await approvedRequisition(tag + "-direct"),
      receiptType: "INVENTORY_PURCHASE", receiptPurpose: "INVENTORY_PURCHASE", workflowType: "STOCK_PURCHASE",
      createExpense: false, linkContext: { locationToId: location.id }, lines: stockLine("-direct")
    };
    await commit({ ...direct, receipt: { ...receipt, currency: "" } }, admin, 400);
    await commit({ ...direct, receipt: { ...receipt, currency: "KES" } }, admin, 400);
    await commit({ ...direct, receipt }, admin, 400);
    await commit({ ...direct, receipt: { ...receipt, fx } }, mechanic, 400);
    const pending = await commit({ ...direct, receipt }, mechanic);
    assert.equal(pending.submissionStatus, "PENDING_REVIEW");
    const movementsBefore = await prisma.inventoryMovement.count();
    const finalized = await commit({ ...direct, receipt: { ...receipt, fx }, submissionId: pending.submissionId }, admin);
    assert.equal(finalized.postedUsdTotal, 100);
    assert.equal(await prisma.inventoryMovement.count(), movementsBefore + 1);
    const directMovement = await prisma.inventoryMovement.findUniqueOrThrow({ where: { id: finalized.createdMovements[0].id } });
    assert.equal(directMovement.totalCost, 100);
    await commit({ ...direct, receipt: { ...receipt, fx }, submissionId: pending.submissionId }, admin, 409);
    assert.equal(await prisma.inventoryMovement.count(), movementsBefore + 1);

    const stock = await commit({
      requisitionId: await approvedRequisition(tag + "-stock"),
      receiptType: "INVENTORY_PURCHASE", receiptPurpose: "INVENTORY_PURCHASE", workflowType: "STOCK_PURCHASE",
      createExpense: false, linkContext: { locationToId: location.id },
      receipt: { ...receipt, receiptNumber: tag + "-stock", fx },
      lines: [{ id: "synthetic-scanned-line", description: tag, quantity: 2, unitPrice: 125000, mode: "NEW",
        selectedCategory: "CONSUMABLES", newItem: { name: tag, sku: tag, category: "CONSUMABLES" } }]
    }, admin);
    assert.equal(stock.expenseId, null);
    const movement = await prisma.inventoryMovement.findUniqueOrThrow({ where: { id: stock.createdMovements[0].id } });
    assert.equal(movement.movementType, "IN");
    assert.equal(movement.projectId, null);
    assert.equal(movement.quantity, 2);
    assert.equal(movement.unitCost, 50);
    assert.equal(movement.totalCost, 100);
    const item = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: movement.itemId } });
    assert.equal(item.unitCost, 50);
    assert.equal(item.quantityInStock, 2);
    for (const id of [finalized.submissionId, stock.submissionId]) {
      const evidence = await prisma.summaryReport.findUniqueOrThrow({ where: { id } });
      const draftReceipt = JSON.parse(evidence.payloadJson || "{}").draft.receipt;
      assert.equal(draftReceipt.currency, "TZS");
      assert.equal(draftReceipt.total, 250000);
      assert.equal(draftReceipt.postedUsdTotal, 100);
      assert.deepEqual(draftReceipt.fx, fx);
    }
    const usd = await commit({ ...direct, requisitionId: await approvedRequisition(tag + "-usd"), lines: stockLine("-usd", 75),
      receipt: { ...receipt, receiptNumber: tag + "-usd", currency: "USD", total: 75 } }, admin);
    const usdMovement = await prisma.inventoryMovement.findUniqueOrThrow({ where: { id: usd.createdMovements[0].id } });
    assert.equal(usdMovement.totalCost, 75);
    console.log("Isolated QA receipt posting passed: expense-only refused (A4), pending, USD stock, TZS stock intake, stored rate, and duplicate retry.");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
