import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import type { AuthSession } from "@/lib/auth/session-types";
import { SESSION_COOKIE_NAME } from "@/lib/auth/session-config";

async function main() {
  const target = new URL(process.env.DATABASE_URL || "postgresql://invalid");
  assert.equal(process.env.GEOFIELDS_QA, "1");
  assert.deepEqual([target.protocol, target.hostname, target.port, target.pathname, target.username, target.search], [
    "postgresql:", "127.0.0.1", "55450", "/geofields_offline_test", "shiftqa", ""
  ], "Refusing to write outside the explicitly designated QA database.");
  process.env.AUTH_SECRET = randomBytes(32).toString("hex");
  const { prisma } = await import("@/lib/prisma");
  const { signSessionToken } = await import("@/lib/auth/session");
  const { POST } = await import("@/app/api/inventory/receipt-intake/commit/route");
  const [identity] = await prisma.$queryRaw<Array<{ db: string; account: string }>>`
    SELECT current_database() AS db, current_user AS account
  `;
  assert.deepEqual(identity, { db: "geofields_offline_test", account: "shiftqa" });
  const [admin, mechanic, project, location] = await Promise.all([
    prisma.user.findFirstOrThrow({ where: { role: "ADMIN", email: { endsWith: "@example.invalid" } } }),
    prisma.user.findFirstOrThrow({ where: { role: "MECHANIC", email: { endsWith: "@example.invalid" } } }),
    prisma.project.findFirstOrThrow({ where: { name: "Offline QA Project" } }),
    prisma.inventoryLocation.findFirstOrThrow({ where: { name: { startsWith: "QA-Shortage-" } } })
  ]);
  async function commit(body: object, actor: typeof admin, expected = 200) {
    const token = await signSessionToken({ userId: actor.id, name: actor.fullName, email: actor.email, role: actor.role as AuthSession["role"] });
    const response = await POST(new NextRequest("http://localhost/api/inventory/receipt-intake/commit", {
      method: "POST",
      headers: { "Content-Type": "application/json", cookie: `${SESSION_COOKIE_NAME}=${token}` },
      body: JSON.stringify(body)
    }));
    const json = await response.json();
    assert.equal(response.status, expected, json.message);
    return json.data;
  }

  try {
    const tag = `QA-FX-${randomUUID().slice(0, 8)}`;
    const receiptDate = "2026-10-04";
    const fx = { source: "MANUAL", receiptDate, rateDate: receiptDate, tzsPerUsd: 2500, reason: "Synthetic QA settlement rate" };
    const receipt = { supplierName: tag, receiptNumber: tag, receiptDate, currency: "TZS", total: 250000 };
    const direct = {
      receiptType: "EXPENSE_ONLY", receiptPurpose: "BUSINESS_EXPENSE_ONLY", createExpense: true, expenseOnlyCategory: "MISC",
      workflowType: "PROJECT_PURCHASE",
      linkContext: { projectId: project.id, clientId: project.clientId }, lines: []
    };
    await commit({ ...direct, receipt: { ...receipt, currency: "" } }, admin, 400);
    await commit({ ...direct, receipt: { ...receipt, currency: "KES" } }, admin, 400);
    await commit({ ...direct, receipt }, admin, 400);
    await commit({ ...direct, receipt: { ...receipt, fx } }, mechanic, 400);
    const pending = await commit({ ...direct, receipt }, mechanic);
    assert.equal(pending.submissionStatus, "PENDING_REVIEW");
    assert.equal(await prisma.expense.count({ where: { receiptNumber: tag } }), 0);
    const finalized = await commit({ ...direct, receipt: { ...receipt, fx }, submissionId: pending.submissionId }, admin);
    assert.equal(finalized.postedUsdTotal, 100);
    const expense = await prisma.expense.findUniqueOrThrow({ where: { id: finalized.expenseId } });
    assert.equal(expense.amount, 100);
    assert.equal(expense.projectId, project.id);
    assert.equal(expense.approvalStatus, "APPROVED");
    await commit({ ...direct, receipt: { ...receipt, fx }, submissionId: pending.submissionId }, admin, 409);
    assert.equal(await prisma.expense.count({ where: { receiptNumber: tag } }), 1);

    const stock = await commit({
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
    const usd = await commit({ ...direct, receipt: { ...receipt, receiptNumber: tag + "-usd", currency: "USD", total: 75 } }, admin);
    assert.equal((await prisma.expense.findUniqueOrThrow({ where: { id: usd.expenseId } })).amount, 75);
    console.log("Isolated QA receipt posting passed: pending, USD expense, TZS expense, TZS stock intake, stored rate, and duplicate retry.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
