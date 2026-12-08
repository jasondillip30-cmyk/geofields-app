// GEV-104 / D-031: Office (and every role without finance:edit) never sees pay NAMES or RATES on expense rows.
// A row is pay when its category OR its subcategory (including the legacy "Subcategory:" note) is a pay label.
// Totals and amounts stay real. Admin and Manager see everything, as before.
// Throwaway Postgres only, synthetic data. Run with GEOFIELDS_GEV104_TEST=1.
import assert from "node:assert/strict";
import { NextRequest } from "next/server";

import { GET as listExpenses, POST as createExpense } from "../src/app/api/expenses/route";
import { GET as analytics } from "../src/app/api/expenses/analytics/route";
import { GET as getExpense, PUT as putExpense } from "../src/app/api/expenses/[expenseId]/route";
import { POST as statusExpense } from "../src/app/api/expenses/[expenseId]/status/route";
import { signSessionToken } from "../src/lib/auth/session";
import type { AuthSession } from "../src/lib/auth/session-types";
import { prisma } from "../src/lib/prisma";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const NAMES = ["Synthetic Driller Alpha", "Synthetic Cook Bravo", "Synthetic Clerk Charlie", "Synthetic Helper Delta", "Synthetic Guard Echo"];
const NOTE_SECRET = "pay-note-secret";
const RECEIPT_SECRET = "payslip-secret.pdf";

async function main() {
  const url = new URL(process.env.DATABASE_URL || "http://invalid");
  assert.equal(process.env.GEOFIELDS_GEV104_TEST, "1", "Set GEOFIELDS_GEV104_TEST=1 to confirm the disposable DB.");
  assert.equal(url.protocol, "postgresql:");
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.port, "55720", "throwaway cluster only");
  assert.match(url.pathname, /^\/geofields_gev104_/);
  const [db] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
  assert.match(db.name, /^geofields_gev104_/);
  assert.equal(await prisma.user.count(), 0, "Use an empty disposable database.");

  const users: Record<string, { id: string; role: AuthSession["role"]; email: string; fullName: string }> = {};
  for (const role of ["ADMIN", "MANAGER", "OFFICE"] as const) {
    const u = await prisma.user.create({
      data: { email: `${role.toLowerCase()}-gev104@example.invalid`, fullName: `Gev104 ${role}`, role, passwordHash: "synthetic-not-a-login" }
    });
    users[role] = { id: u.id, role, email: u.email, fullName: u.fullName };
  }

  const base = { date: new Date("2026-11-10"), approvalStatus: "APPROVED" as const, approvedById: users.ADMIN.id, enteredByUserId: users.MANAGER.id, receiptUrl: "/private/synthetic", receiptFileName: RECEIPT_SECRET, notes: NOTE_SECRET };
  const make = (id: string, data: Record<string, unknown>) =>
    prisma.expense.create({ data: { id, ...base, quantity: 8, unitCost: 25, amount: 200, vendor: NAMES[0], ...data } as never });
  // Pay by category, in each spelling.
  await make("pay-cat-labor", { category: "Labor", vendor: NAMES[0], amount: 200 });
  await make("pay-cat-salaries", { category: "Salaries", vendor: NAMES[1], amount: 300, unitCost: 37.5 });
  await make("pay-cat-wages", { category: "Wages", vendor: NAMES[2], amount: 400, unitCost: 50 });
  // Pay ONLY by subcategory (the GEV-104 gap): the category is not a pay category.
  await make("pay-sub-wages", { category: "Other", subcategory: "Wages", vendor: NAMES[3], amount: 500, unitCost: 62.5 });
  await make("pay-sub-labour", { category: "Camp Food", subcategory: "Labour", vendor: NAMES[4], amount: 600, unitCost: 75 });
  await make("pay-sub-payroll-upper", { category: "Other", subcategory: " PAYROLL ", vendor: NAMES[0], amount: 700, unitCost: 87.5 });
  // Pay only by the legacy "Subcategory:" note prefix (the serializer reads it as the subcategory).
  await make("pay-sub-legacy-note", { category: "Other", subcategory: null, notes: `Subcategory: Salaries\n${NOTE_SECRET}`, vendor: NAMES[1], amount: 800, unitCost: 100 });
  // Not pay: must stay fully visible to Office.
  await make("ok-fuel", { category: "Fuel", subcategory: "Diesel", vendor: "Synthetic Fuel Vendor", amount: 1000, unitCost: 2, quantity: 500, notes: "fuel note" });
  await make("ok-other-wage-word", { category: "Other", subcategory: "Collaboration software", vendor: "Synthetic Software Vendor", amount: 90, unitCost: 9, quantity: 10, notes: "not a pay label" });

  const PAY_IDS = ["pay-cat-labor", "pay-cat-salaries", "pay-cat-wages", "pay-sub-wages", "pay-sub-labour", "pay-sub-payroll-upper", "pay-sub-legacy-note"];
  const OK_IDS = ["ok-fuel", "ok-other-wage-word"];
  const ALL = await prisma.expense.findMany({ orderBy: { id: "asc" } });
  const amountById = new Map(ALL.map((e) => [e.id, e.amount]));
  const totalAll = ALL.reduce((sum, e) => sum + e.amount, 0);

  async function req(role: keyof typeof users, path: string, init?: { method?: string; body?: unknown }) {
    const actor = users[role];
    const token = await signSessionToken({ userId: actor.id, role: actor.role, email: actor.email, name: actor.fullName });
    return new NextRequest("http://localhost" + path, {
      method: init?.method || "GET",
      headers: { cookie: "gf_session=" + token, "content-type": "application/json" },
      ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) })
    });
  }
  async function json(response: Response, status = 200): Promise<Json> {
    const text = await response.text();
    assert.equal(response.status, status, `expected ${status}, got ${response.status}: ${text.slice(0, 200)}`);
    return JSON.parse(text) as Json;
  }
  const params = (expenseId: string) => ({ params: Promise.resolve({ expenseId }) });

  function assertPayRedacted(row: Json, label: string) {
    assert.equal(row.vendor ?? null, null, `${label}: vendor (name) hidden`);
    assert.equal(row.unitCost ?? null, null, `${label}: rate hidden`);
    assert.equal(row.quantity ?? null, null, `${label}: hours/quantity hidden`);
    assert.equal(row.notes ?? null, null, `${label}: notes hidden`);
    assert.equal(row.receiptFileName ?? null, null, `${label}: receipt file name hidden`);
    assert.equal(row.receiptUrl ?? null, null, `${label}: receipt url hidden`);
    assert.equal(row.enteredBy ?? null, null, `${label}: entered-by person hidden`);
    assert.equal(row.approvedBy ?? null, null, `${label}: approved-by person hidden`);
    if (amountById.has(row.id)) assert.equal(row.amount, amountById.get(row.id), `${label}: amount stays real (D-031 anonymity)`);
    else assert.equal(typeof row.amount, "number", `${label}: amount stays real (D-031 anonymity)`);
    const text = JSON.stringify(row);
    for (const secret of [...NAMES, NOTE_SECRET, RECEIPT_SECRET]) assert.ok(!text.includes(secret), `${label}: ${secret} leaked`);
  }

  // ---- Office: list ----
  const officeList = await json(await listExpenses(await req("OFFICE", "/api/expenses")));
  const officeRows = new Map<string, Json>((officeList.data as Json[]).map((r) => [r.id, r]));
  assert.equal(officeRows.size, ALL.length, "Office list keeps every row (amounts stay countable)");
  for (const id of PAY_IDS) assertPayRedacted(officeRows.get(id)!, `Office list ${id}`);
  for (const id of OK_IDS) {
    const row = officeRows.get(id)!;
    const full = ALL.find((e) => e.id === id)!;
    assert.equal(row.vendor, full.vendor, `Office list ${id}: non-pay vendor untouched`);
    assert.equal(row.unitCost, full.unitCost, `Office list ${id}: non-pay unitCost untouched`);
    assert.equal(row.quantity, full.quantity, `Office list ${id}: non-pay quantity untouched`);
  }
  assert.equal(officeList.meta.totalExpenses, totalAll, "Office list total unchanged");

  // ---- Admin and Manager: unchanged ----
  for (const role of ["ADMIN", "MANAGER"] as const) {
    const list = await json(await listExpenses(await req(role, "/api/expenses")));
    const rows = new Map<string, Json>((list.data as Json[]).map((r) => [r.id, r]));
    assert.equal(list.meta.totalExpenses, totalAll, `${role} list total unchanged`);
    for (const e of ALL) {
      const row = rows.get(e.id)!;
      assert.equal(row.vendor, e.vendor, `${role} ${e.id}: vendor visible`);
      assert.equal(row.unitCost, e.unitCost, `${role} ${e.id}: rate visible`);
      assert.equal(row.quantity, e.quantity, `${role} ${e.id}: quantity visible`);
      assert.equal(row.receiptFileName, e.receiptFileName, `${role} ${e.id}: receipt visible`);
      assert.equal(row.amount, e.amount, `${role} ${e.id}: amount`);
    }
    assert.equal(rows.get("pay-cat-labor")!.enteredBy?.fullName, "Gev104 MANAGER", `${role}: entered-by name still visible`);
    assert.equal(rows.get("pay-cat-labor")!.approvedBy?.fullName, "Gev104 ADMIN", `${role}: approved-by name still visible`);
  }

  // ---- Office: expenseId filter on the list, and detail ----
  for (const id of PAY_IDS) {
    const filtered = await json(await listExpenses(await req("OFFICE", `/api/expenses?expenseId=${id}`)));
    assert.equal(filtered.data.length, 1);
    assertPayRedacted(filtered.data[0], `Office list?expenseId ${id}`);
    const detail = await json(await getExpense(await req("OFFICE", `/api/expenses/${id}`), params(id)));
    assertPayRedacted(detail.data, `Office detail ${id}`);
    const adminDetail = await json(await getExpense(await req("ADMIN", `/api/expenses/${id}`), params(id)));
    const full = ALL.find((e) => e.id === id)!;
    assert.equal(adminDetail.data.vendor, full.vendor, `Admin detail ${id}: vendor visible`);
    assert.equal(adminDetail.data.unitCost, full.unitCost, `Admin detail ${id}: rate visible`);
  }
  for (const id of OK_IDS) {
    const detail = await json(await getExpense(await req("OFFICE", `/api/expenses/${id}`), params(id)));
    const full = ALL.find((e) => e.id === id)!;
    assert.equal(detail.data.vendor, full.vendor, `Office detail ${id}: non-pay vendor untouched`);
    assert.equal(detail.data.unitCost, full.unitCost, `Office detail ${id}: non-pay rate untouched`);
  }

  // ---- Totals / analytics unchanged for every role ----
  const analyticsByRole: Record<string, Json> = {};
  for (const role of ["OFFICE", "ADMIN", "MANAGER"] as const) {
    analyticsByRole[role] = await json(await analytics(await req(role, "/api/expenses/analytics?includeAllStatuses=true")));
    assert.equal(analyticsByRole[role].kpis.totalExpenses, totalAll, `${role} analytics total unchanged`);
    assert.ok(!JSON.stringify(analyticsByRole[role]).match(/Synthetic (Driller|Cook|Clerk|Helper|Guard)/), `${role} analytics carries no names`);
  }
  assert.deepEqual(analyticsByRole.OFFICE, analyticsByRole.ADMIN, "analytics identical for Office and Admin");

  // ---- Office: write responses must not echo pay names or rates either ----
  const draft = await prisma.expense.create({
    data: { id: "pay-draft", date: new Date("2026-11-11"), category: "Other", subcategory: "Wages", amount: 150, vendor: NAMES[3], quantity: 6, unitCost: 25, notes: NOTE_SECRET, approvalStatus: "DRAFT", enteredByUserId: users.OFFICE.id }
  });
  const put = await json(
    await putExpense(
      await req("OFFICE", `/api/expenses/${draft.id}`, {
        method: "PUT",
        body: { date: "2026-11-11", amount: 150, category: "Other", subcategory: "Wages", vendor: NAMES[3], quantity: 6, unitCost: 25, notes: NOTE_SECRET }
      }),
      params(draft.id)
    )
  );
  assertPayRedacted(put.data, "Office PUT response");
  assert.equal((await prisma.expense.findUniqueOrThrow({ where: { id: draft.id } })).vendor, NAMES[3], "the stored value is not altered by redaction");
  const submit = await json(await statusExpense(await req("OFFICE", `/api/expenses/${draft.id}/status`, { method: "POST", body: { action: "submit" } }), params(draft.id)));
  assertPayRedacted(submit.data, "Office status response");

  const created = await json(
    await createExpense(
      await req("OFFICE", "/api/expenses", {
        method: "POST",
        body: { date: "2026-11-12", amount: 90, category: "Other", subcategory: "Payroll", vendor: NAMES[4], quantity: 3, unitCost: 30, notes: NOTE_SECRET }
      })
    ),
    201
  );
  assertPayRedacted(created.data, "Office POST response");

  console.log("GEV-104 office pay visibility checks passed.");
  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
