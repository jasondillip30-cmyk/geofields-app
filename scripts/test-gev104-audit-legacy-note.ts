// GEV-104 follow-up (Sentinel P3 audit gap): expense audit snapshots carry no notes, so a pay row labelled only by the
// legacy "Subcategory: Wages" first notes line is not detected. /api/audit-logs must look up the expense's current notes
// for snapshots with a null subcategory, and fail closed (redact) when the expense is deleted.
// Office must not see vendor / hours / rate. Admin and Manager unchanged. Throwaway Postgres :55720, synthetic data.
import assert from "node:assert/strict";
import { NextRequest } from "next/server";

import { GET as auditLogs } from "../src/app/api/audit-logs/route";
import { recordAuditLog } from "../src/lib/audit";
import { signSessionToken } from "../src/lib/auth/session";
import type { AuthSession } from "../src/lib/auth/session-types";
import { prisma } from "../src/lib/prisma";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const NAME = "Synthetic Legacy Payee";
const QTY = 4417;
const RATE = 4417.25;

async function main() {
  const url = new URL(process.env.DATABASE_URL || "http://invalid");
  assert.equal(process.env.GEOFIELDS_GEV104_TEST, "1", "Set GEOFIELDS_GEV104_TEST=1 to confirm the disposable DB.");
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.port, "55720", "throwaway cluster only");
  assert.match(url.pathname, /^\/geofields_gev104_/);
  assert.equal(await prisma.user.count(), 0, "Use an empty disposable database.");

  const users: Record<string, { id: string; role: AuthSession["role"]; email: string; fullName: string }> = {};
  for (const role of ["ADMIN", "MANAGER", "OFFICE"] as const) {
    const u = await prisma.user.create({
      data: { email: `${role.toLowerCase()}-gev104c@example.invalid`, fullName: `Gev104c ${role}`, role, passwordHash: "synthetic-not-a-login" }
    });
    users[role] = { id: u.id, role, email: u.email, fullName: u.fullName };
  }
  const base = { date: new Date("2026-11-10"), approvalStatus: "APPROVED" as const, amount: 100 };
  const make = (id: string, data: Record<string, unknown>) => prisma.expense.create({ data: { id, ...base, ...data } as never });
  // Pay only by the legacy first notes line. Subcategory column is null.
  await make("legacy-pay", { category: "Other", subcategory: null, notes: "Subcategory: Wages\nrest of note", vendor: NAME, quantity: QTY, unitCost: RATE });
  // Legacy note that is not pay.
  await make("legacy-plain", { category: "Other", subcategory: null, notes: "Subcategory: Diesel\nrest", vendor: "Synthetic Fuel Vendor", quantity: 11, unitCost: 13 });
  // Plain row, no legacy note.
  await make("plain", { category: "Fuel", subcategory: null, notes: "fuel note", vendor: "Synthetic Fuel Vendor", quantity: 12, unitCost: 14 });
  // Will be deleted after its audit entry is written.
  await make("deleted-plain", { category: "Fuel", subcategory: null, notes: "fuel", vendor: NAME, quantity: QTY, unitCost: RATE });
  // Its label sits in a legacy note and the row is later relabelled to a non-pay note.
  await make("edited-after", { category: "Other", subcategory: null, notes: "Subcategory: Wages\nrest", vendor: NAME, quantity: QTY, unitCost: RATE });

  const snap = (e: { id: string; category: string; subcategory: string | null; vendor: string | null; quantity: number | null; unitCost: number | null; amount: number }) => ({
    id: e.id, date: "2026-11-10", amount: e.amount, category: e.category, subcategory: e.subcategory, vendor: e.vendor, quantity: e.quantity, unitCost: e.unitCost, receiptNumber: null, approvalStatus: "APPROVED"
  });
  const all = await prisma.expense.findMany();
  for (const e of all) {
    await recordAuditLog({ module: "expenses", entityType: "expense", entityId: e.id, action: "create", description: "synthetic", after: snap(e), actor: { id: users.MANAGER.id, name: users.MANAGER.fullName, role: "MANAGER" } });
  }
  await prisma.expense.delete({ where: { id: "deleted-plain" } });
  await prisma.expense.update({ where: { id: "edited-after" }, data: { notes: "Subcategory: Diesel\nrest" } });

  async function req(role: keyof typeof users) {
    const a = users[role];
    const token = await signSessionToken({ userId: a.id, role: a.role, email: a.email, name: a.fullName });
    return new NextRequest("http://localhost/api/audit-logs?limit=500", { headers: { cookie: "gf_session=" + token } });
  }
  async function logs(role: keyof typeof users) {
    const res = await auditLogs(await req(role));
    const text = await res.text();
    assert.equal(res.status, 200, `${role}: ${text.slice(0, 200)}`);
    const body = JSON.parse(text) as Json;
    return { body, byEntity: new Map<string, Json>((body.data as Json[]).map((e) => [e.entityId, e])) };
  }
  const hidden = (snapValue: Json, label: string) => {
    assert.equal(snapValue.vendor ?? null, null, `${label}: vendor hidden`);
    assert.equal(snapValue.unitCost ?? null, null, `${label}: rate hidden`);
    assert.equal(snapValue.quantity ?? null, null, `${label}: hours hidden`);
    assert.equal(snapValue.amount, 100, `${label}: amount stays`);
  };

  const office = await logs("OFFICE");
  hidden(office.byEntity.get("legacy-pay")!.afterValue, "Office audit legacy-note pay row");
  hidden(office.byEntity.get("deleted-plain")!.afterValue, "Office audit deleted row (cannot tell, fail closed)");
  hidden(office.byEntity.get("edited-after")!.afterValue, "Office audit row edited after the snapshot (cannot tell, fail closed)");
  assert.ok(!JSON.stringify(office.body.data).includes(NAME), "Office audit: legacy pay name leaked");
  for (const id of ["legacy-plain", "plain"]) {
    const s = office.byEntity.get(id)!.afterValue;
    assert.equal(s.vendor, "Synthetic Fuel Vendor", `Office audit ${id}: non-pay vendor unchanged`);
    assert.ok(typeof s.unitCost === "number", `Office audit ${id}: non-pay rate unchanged`);
  }

  for (const role of ["ADMIN", "MANAGER"] as const) {
    const r = await logs(role);
    for (const id of ["legacy-pay", "deleted-plain", "edited-after"]) {
      const s = r.byEntity.get(id)!.afterValue;
      assert.equal(s.vendor, NAME, `${role} audit ${id}: vendor visible`);
      assert.equal(s.unitCost, RATE, `${role} audit ${id}: rate visible`);
    }
  }

  console.log("GEV-104 audit legacy-note checks passed.");
  await prisma.$disconnect();
}

main().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect().catch(() => undefined);
  process.exit(1);
});
