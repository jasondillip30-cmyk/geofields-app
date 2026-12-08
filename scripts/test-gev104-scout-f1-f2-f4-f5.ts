// GEV-104 final hotfix (Scout F1, F2, F4, F5): spending-transactions merchant, movement-linked receipt files,
// embedded receipt links in inventory routes, enteredBy on a pay-linked movement, receiptNumber and rejectionReason.
// Office, Staff and Mechanic must not get pay names. Admin and Manager unchanged. Amounts and totals unchanged.
// Throwaway Postgres :55720, synthetic data only. Run with GEOFIELDS_GEV104_TEST=1.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

import { GET as spending } from "../src/app/api/spending/transactions/route";
import { GET as receiptFile } from "../src/app/api/receipts/files/[owner]/[file]/route";
import { GET as itemDetail } from "../src/app/api/inventory/items/[itemId]/route";
import { GET as movementList } from "../src/app/api/inventory/movements/route";
import { GET as movementDetail } from "../src/app/api/inventory/movements/[movementId]/route";
import { GET as listExpenses } from "../src/app/api/expenses/route";
import { GET as inventoryExpenses } from "../src/app/api/inventory/expenses/route";
import { GET as auditLogs } from "../src/app/api/audit-logs/route";
import { PUT as putExpense } from "../src/app/api/expenses/[expenseId]/route";
import { recordAuditLog } from "../src/lib/audit";
import { signSessionToken } from "../src/lib/auth/session";
import type { AuthSession } from "../src/lib/auth/session-types";
import { prisma } from "../src/lib/prisma";
import { savePrivateReceipt } from "../src/lib/private-receipt-storage";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Role = "ADMIN" | "MANAGER" | "OFFICE" | "STAFF" | "MECHANIC";

const PAYEE = "Synthetic Payee Kilo";
const SUPPLIER = "Synthetic Payee Lima";
const RECEIPT_NO = "receipt-name-secret-1";
const REJECT = "rejection-name-secret-1";
const ENTERER = "Synthetic Enterer Mike";
const NONPAY_MERCHANT = "Synthetic Fuel Vendor";

async function main() {
  const url = new URL(process.env.DATABASE_URL || "http://invalid");
  assert.equal(process.env.GEOFIELDS_GEV104_TEST, "1", "Set GEOFIELDS_GEV104_TEST=1 to confirm the disposable DB.");
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.port, "55720", "throwaway cluster only");
  assert.match(url.pathname, /^\/geofields_gev104_/);
  assert.equal(await prisma.user.count(), 0, "Use an empty disposable database.");
  process.env.RECEIPT_LOCAL_STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "gev104-receipts-"));

  const users = {} as Record<Role, { id: string; role: AuthSession["role"]; email: string; fullName: string }>;
  for (const role of ["ADMIN", "MANAGER", "OFFICE", "STAFF", "MECHANIC"] as const) {
    const u = await prisma.user.create({
      data: { email: `${role.toLowerCase()}-gev104d@example.invalid`, fullName: role === "MANAGER" ? ENTERER : `Gev104d ${role}`, role, passwordHash: "synthetic-not-a-login" }
    });
    users[role] = { id: u.id, role, email: u.email, fullName: u.fullName };
  }
  const client = await prisma.client.create({ data: { name: "Gev104d Client" } });
  const project = await prisma.project.create({
    data: { name: "Gev104d Project", clientId: client.id, location: "QA", startDate: new Date("2026-01-01"), status: "ACTIVE" }
  });

  // Receipt files: one on a pay expense, one only on a movement linked to a pay expense, one non-pay.
  const file = (name: string, owner: string) => savePrivateReceipt({ owner, fileName: name, mimeType: "application/pdf", buffer: Buffer.from("synthetic " + name) });
  const payExpenseFile = await file("pay-expense.pdf", users.MANAGER.id);
  const payMovementFile = await file("pay-movement.pdf", users.MANAGER.id);
  const plainFile = await file("fuel.pdf", users.MANAGER.id);

  const base = { date: new Date("2026-11-10"), approvalStatus: "APPROVED" as const, projectId: project.id };
  const mk = (id: string, data: Record<string, unknown>) => prisma.expense.create({ data: { id, ...base, ...data } as never });
  await mk("pay-cat", { category: "Labor", amount: 200, vendor: PAYEE, receiptNumber: RECEIPT_NO, rejectionReason: REJECT, receiptUrl: payExpenseFile.receiptUrl, enteredByUserId: users.MANAGER.id });
  await mk("pay-legacy", { category: "Other", subcategory: null, notes: "Subcategory: Wages\nx", amount: 300, vendor: PAYEE, receiptNumber: RECEIPT_NO, rejectionReason: REJECT });
  await mk("ok-fuel", { category: "Fuel", subcategory: "Diesel", amount: 1000, vendor: NONPAY_MERCHANT, receiptNumber: "FUEL-1", receiptUrl: plainFile.receiptUrl });

  const item = await prisma.inventoryItem.create({ data: { name: "Gev104d Item", sku: "G104D-1", category: "DRILLING" } });
  const mv = (data: Record<string, unknown>) => prisma.inventoryMovement.create({ data: { itemId: item.id, movementType: "IN", quantity: 1, date: new Date("2026-11-10"), ...data } as never });
  const payMov = await mv({ expenseId: "pay-cat", receiptUrl: payMovementFile.receiptUrl, receiptFileName: "pay-movement.pdf", notes: "movement note" });
  const plainMov = await mv({ expenseId: "ok-fuel", receiptUrl: plainFile.receiptUrl, receiptFileName: "fuel.pdf", notes: "fuel movement note" });

  // Spending transactions: purchase requisitions linked to expenses.
  const req = (id: string, expenseId: string, code: string) =>
    prisma.summaryReport.create({
      data: {
        id, reportDate: new Date("2026-11-10"), reportType: "PURCHASE_REQUISITION", projectId: project.id,
        payloadJson: JSON.stringify({ type: "LIVE_PROJECT_PURCHASE", status: "PURCHASE_COMPLETED", requisitionCode: code, purchase: { expenseId, supplierName: SUPPLIER }, totals: { actualPostedCost: 50 } })
      }
    });
  await req("req-pay", "pay-cat", "REQ-PAY");
  await req("req-legacy", "pay-legacy", "REQ-LEGACY");
  await req("req-ok", "ok-fuel", "REQ-OK");

  // Audit snapshots carry receiptNumber and rejectionReason.
  for (const id of ["pay-cat", "pay-legacy", "ok-fuel"]) {
    const e = await prisma.expense.findUniqueOrThrow({ where: { id } });
    await recordAuditLog({ module: "expenses", entityType: "expense", entityId: id, action: "create", description: "synthetic", after: { id, amount: e.amount, category: e.category, subcategory: e.subcategory, vendor: e.vendor, quantity: e.quantity, unitCost: e.unitCost, receiptNumber: e.receiptNumber, rejectionReason: e.rejectionReason }, actor: { id: users.MANAGER.id, name: users.MANAGER.fullName, role: "MANAGER" } });
  }

  async function reqAs(role: Role, p: string, init?: { method?: string; body?: unknown }) {
    const a = users[role];
    const token = await signSessionToken({ userId: a.id, role: a.role, email: a.email, name: a.fullName });
    return new NextRequest("http://localhost" + p, {
      method: init?.method || "GET",
      headers: { cookie: "gf_session=" + token, "content-type": "application/json" },
      ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) })
    });
  }
  async function json(response: Response, status = 200): Promise<Json> {
    const text = await response.text();
    assert.equal(response.status, status, `expected ${status}, got ${response.status}: ${text.slice(0, 200)}`);
    return text ? (JSON.parse(text) as Json) : {};
  }
  const SECRETS = [PAYEE, SUPPLIER, RECEIPT_NO, REJECT, payExpenseFile.receiptUrl, payMovementFile.receiptUrl];
  const noSecrets = (value: unknown, label: string, extra: string[] = []) => {
    const text = JSON.stringify(value);
    for (const secret of [...SECRETS, ...extra]) assert.ok(!text.includes(secret), `${label}: ${secret} leaked`);
  };
  const NONPAY_ROLES: Role[] = ["OFFICE", "STAFF", "MECHANIC"];
  const PAY_ROLES: Role[] = ["ADMIN", "MANAGER"];

  // ---- F1: /api/spending/transactions ----
  for (const role of ["STAFF", "MECHANIC"] as const) {
    await json(await spending(await reqAs(role, `/api/spending/transactions?projectId=${project.id}`)), 403);
  }
  for (const role of ["OFFICE"] as const) {
    const body = await json(await spending(await reqAs(role, `/api/spending/transactions?projectId=${project.id}`)));
    const rows = new Map<string, Json>((body.rows as Json[]).map((r) => [r.requisitionCode, r]));
    assert.equal(rows.size, 3, `${role}: all transactions listed`);
    for (const code of ["REQ-PAY", "REQ-LEGACY"]) {
      assert.ok(![PAYEE, SUPPLIER].includes(rows.get(code)!.merchant), `${role} spending ${code}: merchant masked, got ${rows.get(code)!.merchant}`);
    }
    assert.equal(rows.get("REQ-OK")!.merchant, NONPAY_MERCHANT, `${role}: non-pay merchant unchanged`);
    noSecrets(body, `${role} spending`);
    for (const q of [PAYEE, SUPPLIER, "kilo", "lima"]) {
      const searched = await json(await spending(await reqAs(role, `/api/spending/transactions?projectId=${project.id}&q=${encodeURIComponent(q)}`)));
      assert.deepEqual(searched.rows, [], `${role} spending q=${q}: searching a hidden name finds nothing`);
    }
    const okSearch = await json(await spending(await reqAs(role, `/api/spending/transactions?projectId=${project.id}&q=${encodeURIComponent(NONPAY_MERCHANT)}`)));
    assert.equal(okSearch.rows.length, 1, `${role}: non-pay merchant search still works`);
  }
  for (const role of PAY_ROLES) {
    const body = await json(await spending(await reqAs(role, `/api/spending/transactions?projectId=${project.id}`)));
    const rows = new Map<string, Json>((body.rows as Json[]).map((r) => [r.requisitionCode, r]));
    assert.equal(rows.get("REQ-PAY")!.merchant, PAYEE, `${role}: pay merchant visible`);
    const searched = await json(await spending(await reqAs(role, `/api/spending/transactions?projectId=${project.id}&q=${encodeURIComponent(PAYEE)}`)));
    assert.equal(searched.rows.length, 2, `${role}: pay merchant search unchanged`);
  }

  // ---- F2: receipt files linked through a movement ----
  const rp = (u: string) => ({ params: Promise.resolve({ owner: u.split("/").slice(-2)[0], file: u.split("/").slice(-1)[0] }) });
  for (const role of NONPAY_ROLES) {
    for (const f of [payExpenseFile, payMovementFile]) {
      assert.equal((await receiptFile(await reqAs(role, f.receiptUrl), rp(f.receiptUrl))).status, 404, `${role}: pay receipt ${f.receiptFileName} not downloadable`);
    }
  }
  assert.equal((await receiptFile(await reqAs("OFFICE", plainFile.receiptUrl), rp(plainFile.receiptUrl))).status, 200, "Office still downloads a non-pay receipt");
  for (const role of PAY_ROLES) {
    for (const f of [payExpenseFile, payMovementFile, plainFile]) {
      assert.equal((await receiptFile(await reqAs(role, f.receiptUrl), rp(f.receiptUrl))).status, 200, `${role} downloads every receipt`);
    }
  }

  // ---- F2 / F4: embedded receipt links and enteredBy in inventory routes ----
  const ip = { params: Promise.resolve({ itemId: item.id }) };
  const mp = (movementId: string) => ({ params: Promise.resolve({ movementId }) });
  for (const role of NONPAY_ROLES) {
    const item_ = await json(await itemDetail(await reqAs(role, `/api/inventory/items/${item.id}`), ip));
    noSecrets(item_, `${role} inventory/items/:id`);
    const itemMovs = new Map<string, Json>([...(item_.data.movements || []), ...(item_.movements || []), ...(item_.data.purchaseHistory || [])].map((m: Json) => [m.id, m]));
    const list = await json(await movementList(await reqAs(role, "/api/inventory/movements")));
    noSecrets(list, `${role} inventory/movements list`);
    const detail = await json(await movementDetail(await reqAs(role, `/api/inventory/movements/${payMov.id}`), mp(payMov.id)));
    noSecrets(detail, `${role} inventory/movements/:id (pay-linked)`, [ENTERER]);
    assert.equal(detail.data.expense?.enteredBy ?? null, null, `${role}: enteredBy of pay-linked expense hidden`);
    const plainDetail = await json(await movementDetail(await reqAs(role, `/api/inventory/movements/${plainMov.id}`), mp(plainMov.id)));
    assert.equal(plainDetail.data.receiptUrl, plainFile.receiptUrl, `${role}: non-pay movement receipt link unchanged`);
    assert.ok(itemMovs.size >= 0);
  }
  for (const role of PAY_ROLES) {
    const detail = await json(await movementDetail(await reqAs(role, `/api/inventory/movements/${payMov.id}`), mp(payMov.id)));
    assert.equal(detail.data.receiptUrl, payMovementFile.receiptUrl, `${role}: pay movement receipt link visible`);
    assert.equal(detail.data.expense?.enteredBy?.fullName, ENTERER, `${role}: enteredBy visible`);
  }

  // ---- F5: receiptNumber and rejectionReason on pay rows ----
  for (const role of ["OFFICE"] as const) {
    const list = await json(await listExpenses(await reqAs(role, "/api/expenses")));
    const rows = new Map<string, Json>((list.data as Json[]).map((r) => [r.id, r]));
    for (const id of ["pay-cat", "pay-legacy"]) {
      assert.equal(rows.get(id)!.receiptNumber ?? null, null, `${role} expenses ${id}: receiptNumber hidden`);
      assert.equal(rows.get(id)!.rejectionReason ?? null, null, `${role} expenses ${id}: rejectionReason hidden`);
    }
    assert.equal(rows.get("ok-fuel")!.receiptNumber, "FUEL-1", `${role}: non-pay receiptNumber unchanged`);
  }
  for (const role of NONPAY_ROLES) {
    const inv = await json(await inventoryExpenses(await reqAs(role, "/api/inventory/expenses")));
    const rows = new Map<string, Json>((inv.data as Json[]).map((r) => [r.id, r]));
    for (const id of ["pay-cat", "pay-legacy"]) {
      assert.equal(rows.get(id)!.receiptNumber ?? null, null, `${role} inventory/expenses ${id}: receiptNumber hidden`);
      assert.equal(rows.get(id)!.rejectionReason ?? null, null, `${role} inventory/expenses ${id}: rejectionReason hidden`);
    }
  }
  {
    const audit = await json(await auditLogs(await reqAs("OFFICE", "/api/audit-logs?limit=500")));
    const byEntity = new Map<string, Json>((audit.data as Json[]).map((e) => [e.entityId, e]));
    for (const id of ["pay-cat", "pay-legacy"]) {
      assert.equal(byEntity.get(id)!.afterValue.receiptNumber ?? null, null, `Office audit ${id}: receiptNumber hidden`);
      assert.equal(byEntity.get(id)!.afterValue.rejectionReason ?? null, null, `Office audit ${id}: rejectionReason hidden`);
    }
    noSecrets(audit.data, "Office audit");
  }
  for (const role of PAY_ROLES) {
    const list = await json(await listExpenses(await reqAs(role, "/api/expenses")));
    const row = (list.data as Json[]).find((r) => r.id === "pay-cat")!;
    assert.equal(row.receiptNumber, RECEIPT_NO, `${role}: receiptNumber visible`);
    assert.equal(row.rejectionReason, REJECT, `${role}: rejectionReason visible`);
  }

  // ---- F5 + PUT: masking the response must not wipe the stored receiptNumber ----
  const draft = await prisma.expense.create({
    data: { id: "pay-draft", date: new Date("2026-11-11"), category: "Labor", amount: 90, vendor: PAYEE, receiptNumber: RECEIPT_NO, approvalStatus: "DRAFT", enteredByUserId: users.OFFICE.id }
  });
  const put = await json(await putExpense(await reqAs("OFFICE", `/api/expenses/${draft.id}`, { method: "PUT", body: { date: "2026-11-11", amount: 95, category: "Labor", receiptNumber: "" } }), { params: Promise.resolve({ expenseId: draft.id }) }));
  assert.equal(put.data.receiptNumber ?? null, null, "Office PUT response: receiptNumber masked");
  const stored = await prisma.expense.findUniqueOrThrow({ where: { id: draft.id } });
  assert.equal(stored.receiptNumber, RECEIPT_NO, "stored receiptNumber kept (import receiptRef / G26-2)");
  assert.equal(stored.amount, 95, "amount still editable");

  console.log("GEV-104 Scout F1/F2/F4/F5 checks passed.");
  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
