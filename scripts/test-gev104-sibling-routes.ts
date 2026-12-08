// GEV-104 follow-up (Sentinel S1, S2, S3, PUT overwrite, receipts): Office, Staff and Mechanic must not get pay
// names or rates from the sibling routes either. Admin and Manager are unchanged. Amounts and totals are unchanged.
// Throwaway Postgres :55720, synthetic data only. Run with GEOFIELDS_GEV104_TEST=1.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { NextRequest } from "next/server";

import { GET as auditLogs } from "../src/app/api/audit-logs/route";
import { GET as inventoryExpenses } from "../src/app/api/inventory/expenses/route";
import { GET as laborEntries, POST as postLaborEntry } from "../src/app/api/projects/[projectId]/labor-entries/route";
import { GET as receiptFile } from "../src/app/api/receipts/files/[owner]/[file]/route";
import { GET as getExpense, PUT as putExpense } from "../src/app/api/expenses/[expenseId]/route";
import { recordAuditLog } from "../src/lib/audit";
import { signSessionToken } from "../src/lib/auth/session";
import type { AuthSession } from "../src/lib/auth/session-types";
import { prisma } from "../src/lib/prisma";
import { savePrivateReceipt } from "../src/lib/private-receipt-storage";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const NAME = "Synthetic Payee Zulu";
const PERSON = "Synthetic Crew Yankee";
const NOTE = "pay-note-secret-2";
const RECEIPT = "payslip-secret-2.pdf";

async function main() {
  const url = new URL(process.env.DATABASE_URL || "http://invalid");
  assert.equal(process.env.GEOFIELDS_GEV104_TEST, "1", "Set GEOFIELDS_GEV104_TEST=1 to confirm the disposable DB.");
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.port, "55720", "throwaway cluster only");
  assert.match(url.pathname, /^\/geofields_gev104_/);
  assert.equal(await prisma.user.count(), 0, "Use an empty disposable database.");
  process.env.RECEIPT_LOCAL_STORAGE_DIR = mkdtempSync(path.join(tmpdir(), "gev104-receipts-"));

  const users: Record<string, { id: string; role: AuthSession["role"]; email: string; fullName: string }> = {};
  for (const role of ["ADMIN", "MANAGER", "OFFICE", "STAFF", "MECHANIC"] as const) {
    const u = await prisma.user.create({
      data: { email: `${role.toLowerCase()}-gev104b@example.invalid`, fullName: `Gev104b ${role}`, role, passwordHash: "synthetic-not-a-login" }
    });
    users[role] = { id: u.id, role, email: u.email, fullName: u.fullName };
  }
  const client = await prisma.client.create({ data: { name: "Gev104 Synthetic Client" } });
  const project = await prisma.project.create({
    data: { name: "Gev104 Synthetic Project", clientId: client.id, location: "QA Site", startDate: new Date("2026-01-01"), status: "ACTIVE" }
  });

  const receipt = await savePrivateReceipt({ owner: users.MANAGER.id, fileName: RECEIPT, mimeType: "application/pdf", buffer: Buffer.from("synthetic payslip") });
  const plainReceipt = await savePrivateReceipt({ owner: users.MANAGER.id, fileName: "fuel.pdf", mimeType: "application/pdf", buffer: Buffer.from("synthetic fuel receipt") });
  const base = { date: new Date("2026-11-10"), approvalStatus: "APPROVED" as const, approvedById: users.ADMIN.id, enteredByUserId: users.MANAGER.id, projectId: project.id };
  const make = (id: string, data: Record<string, unknown>) => prisma.expense.create({ data: { id, ...base, ...data } as never });
  await make("pay-a", { category: "Labor", amount: 200, vendor: NAME, quantity: 8, unitCost: 25, notes: NOTE, receiptUrl: receipt.receiptUrl, receiptFileName: RECEIPT });
  await make("pay-b", { category: "Other", subcategory: "Wages - Juma", amount: 300, vendor: NAME, quantity: 6, unitCost: 50, notes: NOTE, receiptUrl: receipt.receiptUrl, receiptFileName: RECEIPT });
  await make("ok-a", { category: "Fuel", subcategory: "Diesel", amount: 1000, vendor: "Synthetic Fuel Vendor", quantity: 500, unitCost: 2, notes: "fuel note", receiptUrl: plainReceipt.receiptUrl, receiptFileName: "fuel.pdf" });
  const payIds = ["pay-a", "pay-b"];
  const full = new Map((await prisma.expense.findMany()).map((e) => [e.id, e]));

  const rig = await prisma.rig.create({ data: { rigCode: "G104-RIG", serialNumber: "G104-RIG", model: "QA", status: "ACTIVE" } });
  for (const [i, hours, rate] of [[1, 8, 25], [2, 6, 40]] as const) {
    await prisma.projectLaborEntry.create({
      data: { projectId: project.id, rigId: rig.id, workDate: new Date(`2026-11-0${i}`), crewRole: "Driller", personLabel: `${PERSON} ${i}`, hoursWorked: hours, hourlyRate: rate, totalCost: hours * rate, notes: NOTE, createdByUserId: users.MANAGER.id }
    });
  }
  const laborTotal = 8 * 25 + 6 * 40;

  // Audit entries as the app writes them.
  const snap = (e: { id: string; category: string; subcategory: string | null; vendor: string | null; quantity: number | null; unitCost: number | null; amount: number }) => ({
    id: e.id, date: "2026-11-10", amount: e.amount, category: e.category, subcategory: e.subcategory, vendor: e.vendor, quantity: e.quantity, unitCost: e.unitCost, receiptNumber: null, approvalStatus: "APPROVED"
  });
  for (const id of ["pay-a", "pay-b", "ok-a"]) {
    const e = full.get(id)!;
    await recordAuditLog({ module: "expenses", entityType: "expense", entityId: id, action: "create", description: "synthetic", before: id === "pay-b" ? snap(e) : null, after: snap(e), actor: { id: users.MANAGER.id, name: users.MANAGER.fullName, role: "MANAGER" } });
  }
  await recordAuditLog({
    module: "projects", entityType: "project_labor_entry", entityId: "labor-x", action: "create", description: "synthetic labor entry",
    after: { projectId: project.id, workDate: "2026-11-01", crewRole: "Driller", personLabel: PERSON, hoursWorked: 8, hourlyRate: 25, totalCost: 200, notes: NOTE },
    actor: { id: users.MANAGER.id, name: users.MANAGER.fullName, role: "MANAGER" }
  });

  async function req(role: keyof typeof users, p: string, init?: { method?: string; body?: unknown }) {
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
  const eparams = (expenseId: string) => ({ params: Promise.resolve({ expenseId }) });
  const SECRETS = [NAME, PERSON, NOTE, RECEIPT, receipt.receiptUrl.split("/").at(-1)!];
  const noSecrets = (value: unknown, label: string) => {
    const text = JSON.stringify(value);
    for (const secret of SECRETS) assert.ok(!text.includes(secret), `${label}: ${secret} leaked`);
  };

  // ---- S2: /api/inventory/expenses (inventory:view: Office, Staff, Mechanic) ----
  for (const role of ["OFFICE", "STAFF", "MECHANIC"] as const) {
    const body = await json(await inventoryExpenses(await req(role, "/api/inventory/expenses")));
    const rows = new Map<string, Json>((body.data as Json[]).map((r) => [r.id, r]));
    assert.equal(rows.size, 3, `${role}: every row still listed`);
    for (const id of payIds) {
      const row = rows.get(id)!;
      assert.equal(row.vendor ?? null, null, `${role} inventory/expenses ${id}: vendor hidden`);
      assert.equal(row.notes ?? null, null, `${role} inventory/expenses ${id}: notes hidden`);
      assert.equal(row.receiptUrl ?? null, null, `${role} inventory/expenses ${id}: receipt hidden`);
      assert.equal(row.enteredBy ?? null, null, `${role} inventory/expenses ${id}: entered-by hidden`);
      assert.equal(row.approvedBy ?? null, null, `${role} inventory/expenses ${id}: approved-by hidden`);
      assert.equal(row.amount, full.get(id)!.amount, `${role} inventory/expenses ${id}: amount stays`);
    }
    noSecrets(body, `${role} inventory/expenses`);
    assert.equal(rows.get("ok-a")!.vendor, "Synthetic Fuel Vendor", `${role}: non-pay vendor unchanged`);
    assert.equal(rows.get("ok-a")!.receiptUrl, plainReceipt.receiptUrl, `${role}: non-pay receipt unchanged`);
  }
  for (const role of ["ADMIN", "MANAGER"] as const) {
    const body = await json(await inventoryExpenses(await req(role, "/api/inventory/expenses")));
    const row = (body.data as Json[]).find((r) => r.id === "pay-b")!;
    assert.equal(row.vendor, NAME, `${role}: pay vendor visible`);
    assert.equal(row.notes, NOTE, `${role}: pay notes visible`);
    assert.equal(row.enteredBy?.fullName, "Gev104b MANAGER", `${role}: entered-by visible`);
  }

  // ---- S1: /api/projects/:id/labor-entries (finance:view: Office; Staff and Mechanic get 403) ----
  const lp = { params: Promise.resolve({ projectId: project.id }) };
  for (const role of ["STAFF", "MECHANIC"] as const) await json(await laborEntries(await req(role, `/api/projects/${project.id}/labor-entries`), lp), 403);
  const officeLabor = await json(await laborEntries(await req("OFFICE", `/api/projects/${project.id}/labor-entries`), lp));
  assert.equal(officeLabor.data.length, 2);
  for (const e of officeLabor.data as Json[]) {
    for (const key of ["personLabel", "crewRole", "hoursWorked", "hourlyRate", "notes", "createdBy"]) assert.equal(e[key] ?? null, null, `Office labor ${key} hidden`);
  }
  assert.equal((officeLabor.data as Json[]).reduce((s, e) => s + e.totalCost, 0), laborTotal, "Office labor total unchanged");
  noSecrets(officeLabor, "Office labor");
  for (const role of ["ADMIN", "MANAGER"] as const) {
    const body = await json(await laborEntries(await req(role, `/api/projects/${project.id}/labor-entries`), lp));
    assert.equal(body.data.length, 2);
    for (const e of body.data as Json[]) {
      assert.match(e.personLabel, /^Synthetic Crew Yankee/, `${role}: person visible`);
      assert.ok(e.hourlyRate > 0 && e.hoursWorked > 0, `${role}: hours and rate visible`);
    }
    assert.equal((body.data as Json[]).reduce((s, e) => s + e.totalCost, 0), laborTotal);
  }
  const posted = await json(
    await postLaborEntry(
      await req("OFFICE", `/api/projects/${project.id}/labor-entries`, { method: "POST", body: { workDate: "2026-11-05", hoursWorked: 4, hourlyRate: 30, personLabel: PERSON, crewRole: "Helper", notes: NOTE } }),
      lp
    ),
    201
  );
  noSecrets(posted, "Office labor POST response");
  assert.equal(posted.data.totalCost, 120);
  assert.equal((await prisma.projectLaborEntry.count({ where: { projectId: project.id } })), 3, "the entry is stored");

  // ---- S3: /api/audit-logs (reports:view: Office; Staff and Mechanic get 403) ----
  for (const role of ["STAFF", "MECHANIC"] as const) await json(await auditLogs(await req(role, "/api/audit-logs")), 403);
  const officeAudit = await json(await auditLogs(await req("OFFICE", "/api/audit-logs?limit=500")));
  noSecrets(officeAudit.data, "Office audit logs");
  const byEntity = new Map<string, Json>((officeAudit.data as Json[]).map((e) => [e.entityId, e]));
  for (const id of payIds) {
    const after = byEntity.get(id)!.afterValue;
    assert.equal(after.vendor ?? null, null, `Office audit ${id}: vendor hidden`);
    assert.equal(after.unitCost ?? null, null, `Office audit ${id}: rate hidden`);
    assert.equal(after.quantity ?? null, null, `Office audit ${id}: hours hidden`);
    assert.equal(after.amount, full.get(id)!.amount, `Office audit ${id}: amount stays`);
    assert.equal(after.category, full.get(id)!.category, `Office audit ${id}: category stays`);
  }
  const beforeSnap = byEntity.get("pay-b")!.beforeValue;
  assert.equal(beforeSnap.vendor ?? null, null, "Office audit before-snapshot: vendor hidden");
  const labourAudit = byEntity.get("labor-x")!.afterValue;
  for (const key of ["personLabel", "crewRole", "hoursWorked", "hourlyRate", "notes"]) assert.equal(labourAudit[key] ?? null, null, `Office audit labor ${key} hidden`);
  assert.equal(labourAudit.totalCost, 200, "Office audit labor total stays");
  assert.equal(byEntity.get("ok-a")!.afterValue.vendor, "Synthetic Fuel Vendor", "non-pay audit snapshot unchanged");
  for (const role of ["ADMIN", "MANAGER"] as const) {
    const body = await json(await auditLogs(await req(role, "/api/audit-logs?limit=500")));
    const m = new Map<string, Json>((body.data as Json[]).map((e) => [e.entityId, e]));
    assert.equal(m.get("pay-a")!.afterValue.vendor, NAME, `${role}: audit vendor visible`);
    assert.equal(m.get("pay-a")!.afterValue.unitCost, 25, `${role}: audit rate visible`);
    assert.equal(m.get("labor-x")!.afterValue.personLabel, PERSON, `${role}: audit person visible`);
  }

  // ---- Receipt files: a pay row's receipt is not downloadable by roles without pay access ----
  const [rOwner, rFile] = receipt.receiptUrl.split("/").slice(-2);
  const [pOwner, pFile] = plainReceipt.receiptUrl.split("/").slice(-2);
  const rp = (owner: string, file: string) => ({ params: Promise.resolve({ owner, file }) });
  assert.equal((await receiptFile(await req("OFFICE", receipt.receiptUrl), rp(rOwner, rFile))).status, 404, "Office cannot download a pay receipt");
  for (const role of ["ADMIN", "MANAGER"] as const) assert.equal((await receiptFile(await req(role, receipt.receiptUrl), rp(rOwner, rFile))).status, 200, `${role} can download a pay receipt`);
  assert.equal((await receiptFile(await req("OFFICE", plainReceipt.receiptUrl), rp(pOwner, pFile))).status, 200, "Office can still download a non-pay receipt");

  // ---- PUT overwrite: a viewer who cannot see pay fields must not wipe them ----
  const draft = await prisma.expense.create({
    data: { id: "pay-draft", date: new Date("2026-11-11"), category: "Other", subcategory: "Casual labour", amount: 150, vendor: NAME, quantity: 6, unitCost: 25, notes: NOTE, receiptUrl: receipt.receiptUrl, receiptFileName: RECEIPT, approvalStatus: "DRAFT", enteredByUserId: users.OFFICE.id, projectId: project.id }
  });
  const blankForm = { date: "2026-11-12", amount: 175, category: "Other", subcategory: "Casual labour", vendor: "", quantity: "", unitCost: "", notes: "", receiptUrl: "", projectId: project.id };
  const put = await json(await putExpense(await req("OFFICE", `/api/expenses/${draft.id}`, { method: "PUT", body: blankForm }), eparams(draft.id)));
  noSecrets(put, "Office PUT response");
  const stored = await prisma.expense.findUniqueOrThrow({ where: { id: draft.id } });
  assert.equal(stored.vendor, NAME, "PUT kept stored vendor");
  assert.equal(stored.unitCost, 25, "PUT kept stored rate");
  assert.equal(stored.quantity, 6, "PUT kept stored hours");
  assert.equal(stored.notes, NOTE, "PUT kept stored notes");
  assert.equal(stored.receiptUrl, receipt.receiptUrl, "PUT kept stored receipt");
  assert.equal(stored.amount, 175, "fields the caller can see are still saved (amount)");
  assert.equal(stored.date.toISOString().slice(0, 10), "2026-11-12", "fields the caller can see are still saved (date)");
  // Relabelling a pay row to a non-pay label must not unlock its names for Office.
  const relabel = await json(await putExpense(await req("OFFICE", `/api/expenses/${draft.id}`, { method: "PUT", body: { ...blankForm, category: "Fuel", subcategory: "Diesel" } }), eparams(draft.id)));
  noSecrets(relabel, "Office PUT relabel response");
  noSecrets(await json(await getExpense(await req("OFFICE", `/api/expenses/${draft.id}`), eparams(draft.id))), "Office detail after relabel attempt");
  const afterRelabel = await prisma.expense.findUniqueOrThrow({ where: { id: draft.id } });
  assert.equal(afterRelabel.vendor, NAME, "relabel attempt kept vendor");
  assert.equal(afterRelabel.subcategory, "Casual labour", "a viewer without pay access cannot relabel a pay row");
  // Admin: PUT still writes what it is given.
  const adminPut = await json(await putExpense(await req("ADMIN", `/api/expenses/${draft.id}`, { method: "PUT", body: { ...blankForm, vendor: "Synthetic Payee Admin", quantity: 5, unitCost: 30, notes: "admin note" } }), eparams(draft.id)));
  assert.equal(adminPut.data.vendor, "Synthetic Payee Admin");
  const adminStored = await prisma.expense.findUniqueOrThrow({ where: { id: draft.id } });
  assert.equal(adminStored.unitCost, 30);
  assert.equal(adminStored.notes, "admin note");
  // A non-pay row is still fully editable by Office.
  await prisma.expense.create({ data: { id: "plain-draft", date: new Date("2026-11-11"), category: "Fuel", amount: 10, vendor: "Old Vendor", approvalStatus: "DRAFT", enteredByUserId: users.OFFICE.id } });
  await json(await putExpense(await req("OFFICE", "/api/expenses/plain-draft", { method: "PUT", body: { date: "2026-11-11", amount: 20, category: "Fuel", vendor: "New Vendor" } }), eparams("plain-draft")));
  assert.equal((await prisma.expense.findUniqueOrThrow({ where: { id: "plain-draft" } })).vendor, "New Vendor", "non-pay rows stay editable");

  console.log("GEV-104 sibling route checks passed.");
  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
