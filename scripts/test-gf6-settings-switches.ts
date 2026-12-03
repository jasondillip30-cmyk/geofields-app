// GF-6 Admin Settings, route level: each switch S1-S5 at its default (= GF-5 behaviour), turned
// to the other value, and back again, enforced on the very next request. Also: S4 ON/OFF and
// S5 ON/OFF (Q3: Manager approves Office's own stock use when S5 is OFF), selfApproved audit
// extras, revenue/stock unchanged by toggles and failed attempts, corrupt value, read errors
// (503) and a missing table (defaults). Disposable local Postgres with synthetic data only.
import assert from "node:assert/strict";
import { openGf5TestDb } from "./lib/gf5-route-test-harness";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

const S1 = "drilling.office_can_decide";
const S2 = "drilling.office_can_approve_own";
const S3 = "drilling.manager_admin_can_approve_own";
const S4 = "workshop.manager_can_approve_own_restock";
const S5 = "stock.office_can_approve_own_usage";

async function main() {
  const { prisma, user, request, call, params, baseFixtures, rawDb } = await openGf5TestDb();
  const settingKey = await import("../src/app/api/admin/settings/[key]/route");
  const reports = await import("../src/app/api/drilling-reports/route");
  const reportStatus = await import("../src/app/api/drilling-reports/[reportId]/status/route");
  const spending = await import("../src/app/api/spending/summary/route");
  const requisitions = await import("../src/app/api/requisitions/route");
  const requisitionStatus = await import("../src/app/api/requisitions/[requisitionId]/status/route");
  const usage = await import("../src/app/api/inventory/usage-requests/route");
  const usageStatus = await import("../src/app/api/inventory/usage-requests/[requestId]/status/route");
  const batches = await import("../src/app/api/inventory/usage-requests/batches/route");
  const batchDecision = await import("../src/app/api/inventory/usage-requests/batches/[batchId]/decision/route");
  try {
    const [admin, admin2, managerA, managerB, o1, o2, field, staff, mechanic] = await Promise.all([
      user("ADMIN"), user("ADMIN", "admin2"), user("MANAGER", "manager-a"), user("MANAGER", "manager-b"),
      user("OFFICE", "office-1"), user("OFFICE", "office-2"), user("FIELD"), user("STAFF"), user("MECHANIC")
    ]);
    type Actor = typeof admin;
    const { project, rig, rate, location } = await baseFixtures();
    await prisma.user.update({ where: { id: field.id }, data: { currentAssignment: rig.rigCode } });
    const item = await prisma.inventoryItem.create({ data: {
      name: "GF6 Bit", sku: "GF6-BIT", category: "DRILLING", quantityInStock: 1000, unitCost: 10, locationId: location.id
    } });
    const workshop = await prisma.mechanic.create({ data: { fullName: "GF6 Mechanic", specialization: "Rigs" } });
    const maintenance = await prisma.maintenanceRequest.create({ data: {
      requestCode: "GF6-MR-1", requestDate: new Date("2025-02-01"), rigId: rig.id, projectId: project.id, clientId: project.clientId,
      mechanicId: workshop.id, issueDescription: "Synthetic service", materialsNeeded: "Bit", urgency: "LOW", photoUrls: "[]", status: "IN_REPAIR"
    } });

    // Helpers.
    const current: Record<string, boolean> = { [S1]: true, [S2]: true, [S3]: true, [S4]: false, [S5]: true };
    const set = async (key: string, value: boolean, actor: Actor = admin) => {
      await call(settingKey.PUT(await request(`/api/admin/settings/${key}`, actor, { value, expectedValue: current[key], reason: `GF6 set ${key} ${value}` }, "PUT"), params({ key })), 200, `set ${key}=${value}`);
      current[key] = value;
    };
    let hole = 0;
    const report = async (actor: Actor) => (await call(reports.POST(await request("/api/drilling-reports", actor, {
      date: "2025-02-03", projectId: project.id, rigId: rig.id, holeNumber: `GF6-${++hole}`, areaLocation: "QA Site",
      fromMeter: 0, toMeter: 1, workHours: 1, billableLines: [{ itemCode: rate.itemCode, unit: rate.unit, quantity: 1 }]
    })), 201, `${actor.role} submits report`)).data.id as string;
    const decideReport = async (actor: Actor, id: string, action: "approve" | "reject", code: number) =>
      call(reportStatus.POST(await request(`/api/drilling-reports/${id}/status`, actor, { action, ...(action === "reject" ? { reason: "GF6 reject" } : {}) }), params({ reportId: id })), code, `${actor.role} ${action} report`);
    const income = async () => (await call(spending.GET(await request(`/api/spending/summary?projectId=${project.id}`, managerA)), 200, "summary")).totals.income as number;
    const restock = async (actor: Actor) => (await call(requisitions.POST(await request("/api/requisitions", actor, {
      type: "INVENTORY_STOCK_UP", category: "Materials", stockLocationId: location.id, notes: "GF6",
      lineItems: [{ description: item.name, quantity: 1, estimatedUnitCost: 10 }]
    })), 201, `${actor.role} creates restock`)).data.id as string;
    const decideRestock = async (actor: Actor, id: string, code: number, action = "approve") =>
      call(requisitionStatus.POST(await request(`/api/requisitions/${id}/status`, actor, { action, ...(action === "reject" ? { reason: "GF6 reject" } : {}) }), params({ requisitionId: id })), code, `${actor.role} ${action} restock`);
    const stockUse = async (actor: Actor) => (await call(usage.POST(await request("/api/inventory/usage-requests", actor,
      actor.role === "FIELD"
        ? { reasonType: "DRILLING_REPORT", projectId: project.id, rigId: rig.id, itemId: item.id, quantity: 1, reasonDetails: "GF6 field" }
        : { reasonType: "MAINTENANCE", maintenanceRequestId: maintenance.id, projectId: project.id, rigId: rig.id, itemId: item.id, quantity: 1, reasonDetails: "GF6" })),
    201, `${actor.role} creates stock use`)).data.id as string;
    const decideUse = async (actor: Actor, id: string, action: "approve" | "reject", code: number) =>
      call(usageStatus.POST(await request(`/api/inventory/usage-requests/${id}/status`, actor, { action, note: "GF6 note" }), params({ requestId: id })), code, `${actor.role} ${action} stock use`);
    const stock = async () => (await prisma.inventoryItem.findUniqueOrThrow({ where: { id: item.id } })).quantityInStock;
    const lastAudit = async (entityId: string) => JSON.parse((await prisma.auditLog.findFirstOrThrow({ where: { entityId }, orderBy: { createdAt: "desc" } })).afterValueJson || "{}");

    // ---- 8.2 defaults (empty settings table) = GF-5 behaviour ----
    assert.equal(await prisma.appSetting.count(), 0);
    let r = await report(field); await decideReport(o1, r, "approve", 200);
    assert.equal((await lastAudit(r)).selfApproved, undefined, "no selfApproved for someone else's report");
    r = await report(o1); await decideReport(o1, r, "approve", 200);
    assert.deepEqual([(await lastAudit(r)).selfApproved, (await lastAudit(r)).rule], [true, S2]);
    r = await report(managerA); await decideReport(managerA, r, "approve", 200);
    assert.equal((await lastAudit(r)).rule, S3);
    r = await report(admin); await decideReport(admin, r, "approve", 200);
    r = await report(field);
    await decideReport(field, r, "approve", 403); await decideReport(staff, r, "approve", 403); await decideReport(mechanic, r, "approve", 403);
    const fieldOwn = await report(field); await decideReport(field, fieldOwn, "approve", 403);
    let q = await restock(managerA);
    await decideRestock(managerA, q, 403); await decideRestock(admin, q, 403); await decideRestock(o1, q, 403); await decideRestock(managerB, q, 200);
    q = await restock(o1); await decideRestock(o1, q, 403); await decideRestock(managerA, q, 200);
    let u = await stockUse(o1); await decideUse(o1, u, "approve", 200);
    assert.equal((await lastAudit(u)).rule, S5);
    u = await stockUse(field); await decideUse(field, u, "approve", 403); await decideUse(o1, u, "approve", 200);
    u = await stockUse(o1); await decideUse(managerA, u, "approve", 403); await decideUse(admin, u, "approve", 403); await decideUse(o1, u, "approve", 200);
    const baselineIncome = await income();
    assert.equal(baselineIncome, 400);

    // ---- S1 OFF: Office cannot approve or reject; Manager still can ----
    await set(S1, false);
    r = await report(field);
    const stockBefore = await stock();
    await decideReport(o1, r, "approve", 403); await decideReport(o1, r, "reject", 403);
    const ownOffice = await report(o1); await decideReport(o1, ownOffice, "approve", 403);
    assert.equal(await income(), baselineIncome);
    assert.equal(await stock(), stockBefore);
    await decideReport(managerA, r, "approve", 200);
    await set(S1, true);
    await decideReport(o1, ownOffice, "approve", 200); // pending item decided at action time
    assert.equal(await income(), baselineIncome + 200);

    // ---- S2 OFF (S1 ON): Office approves others' but not its own; reject own still allowed ----
    await set(S2, false);
    r = await report(field); await decideReport(o1, r, "approve", 200);
    const o1Report = await report(o1);
    await decideReport(o1, o1Report, "approve", 403);
    await decideReport(o2, o1Report, "approve", 200);
    const o1Report2 = await report(o1); await decideReport(o1, o1Report2, "reject", 200);
    const o1Report3 = await report(o1); await decideReport(managerA, o1Report3, "approve", 200);
    // S2 has no effect while S1 is OFF (Office decides nothing).
    await set(S1, false); await set(S2, true);
    const moot = await report(o1); await decideReport(o1, moot, "approve", 403);
    await set(S1, true);
    await decideReport(o1, moot, "approve", 200);

    // ---- S3 OFF: Managers and Admins cannot approve their own; others' still fine ----
    await set(S3, false);
    const mReport = await report(managerA); await decideReport(managerA, mReport, "approve", 403);
    const aReport = await report(admin); await decideReport(admin, aReport, "approve", 403);
    await decideReport(managerB, mReport, "approve", 200); await decideReport(admin2, aReport, "approve", 200);
    assert.equal((await lastAudit(mReport)).selfApproved, undefined);
    r = await report(o1); await decideReport(o1, r, "approve", 200); // Office follows S2, not S3
    const mReject = await report(managerA); await decideReport(managerA, mReject, "reject", 200);
    await set(S3, true);
    const mReport2 = await report(managerA); await decideReport(managerA, mReport2, "approve", 200);

    // ---- S4 ON: a Manager may approve their own restock; Admin and Office still cannot ----
    const pendingOwn = await restock(managerA);
    await decideRestock(managerA, pendingOwn, 403);
    await set(S4, true);
    await decideRestock(admin, pendingOwn, 403); await decideRestock(o1, pendingOwn, 403);
    await decideRestock(managerA, pendingOwn, 200); // pending item decided at action time
    assert.deepEqual([(await lastAudit(pendingOwn)).selfApproved, (await lastAudit(pendingOwn)).rule], [true, S4]);
    q = await restock(managerB); await decideRestock(managerA, q, 200);
    assert.equal((await lastAudit(q)).selfApproved, undefined);
    q = await restock(o1); await decideRestock(o1, q, 403); await decideRestock(managerA, q, 200);
    // ---- S4 OFF again: guard is back exactly as before ----
    await set(S4, false);
    q = await restock(managerA);
    const message = (await decideRestock(managerA, q, 403)).message;
    assert.equal(message, "Workshop replenishment must be reviewed by a Manager other than the requester.");
    await decideRestock(managerB, q, 200);

    // ---- S5 OFF: Office cannot approve/issue its own; O2 or a Manager approves (Q3) ----
    await set(S5, false);
    const stockAtS5 = await stock();
    const movementsAtS5 = await prisma.inventoryMovement.count();
    const expensesAtS5 = await prisma.expense.count();
    u = await stockUse(o1); await decideUse(o1, u, "approve", 403);
    assert.deepEqual([await stock(), await prisma.inventoryMovement.count(), await prisma.expense.count()], [stockAtS5, movementsAtS5, expensesAtS5]);
    await decideUse(o2, u, "approve", 200);
    assert.equal(await stock(), stockAtS5 - 1);
    const rejectOwn = await stockUse(o1); await decideUse(o1, rejectOwn, "reject", 200);
    const managerOk = await stockUse(o1); await decideUse(managerA, managerOk, "approve", 200);
    assert.equal(await stock(), stockAtS5 - 2);
    // Manager only covers Office-created requests; Admin, Field and Staff still cannot approve.
    const mechUse = await stockUse(mechanic);
    await decideUse(managerA, mechUse, "approve", 403); await decideUse(admin, mechUse, "approve", 403);
    await decideUse(field, mechUse, "approve", 403); await decideUse(staff, mechUse, "approve", 403);
    await decideUse(o1, mechUse, "approve", 200);
    // Batch decisions follow the same rule.
    const batch = (await call(batches.POST(await request("/api/inventory/usage-requests/batches", o1, {
      reasonType: "MAINTENANCE", maintenanceRequestId: maintenance.id, projectId: project.id, rigId: rig.id, reasonDetails: "GF6 batch", lines: [{ itemId: item.id, quantity: 2 }]
    })), 201, "office creates batch")).data;
    const decideBatch = async (actor: Actor, code: number) => call(batchDecision.POST(await request(`/api/inventory/usage-requests/batches/${batch.id}/decision`, actor, {
      decisions: [{ lineId: batch.lines[0].id, action: "approve", note: "GF6" }]
    }), params({ batchId: batch.id })), code, `${actor.role} decides batch`);
    await decideBatch(o1, 403);
    await set(S5, true);
    // ---- S5 back ON: Office own approval works again; Manager is refused again ----
    const managerAgain = await stockUse(o1); await decideUse(managerA, managerAgain, "approve", 403);
    await decideUse(o1, managerAgain, "approve", 200);
    await decideBatch(o1, 200);
    assert.equal((await lastAudit(batch.id)).rule, S5);

    // ---- Corrupt stored value -> stricter (OFF) ----
    await prisma.appSetting.update({ where: { companyId_key: { companyId: "cmp_geofields", key: S1 } }, data: { valueJson: "banana" } });
    r = await report(field); await decideReport(o1, r, "approve", 403); await decideReport(managerA, r, "approve", 200);
    await prisma.appSetting.update({ where: { companyId_key: { companyId: "cmp_geofields", key: S1 } }, data: { valueJson: "true" } });

    // ---- Settings read error -> decision endpoints 503, nothing approved ----
    const pendingReport = await report(o1);
    const pendingRestock = await restock(managerA);
    const pendingUse = await stockUse(o1);
    const incomeBefore = await income(); const stockBefore503 = await stock();
    await rawDb.$executeRawUnsafe(`ALTER TABLE "AppSetting" RENAME COLUMN "valueJson" TO "gf6_broken"`);
    await decideReport(o1, pendingReport, "approve", 503);
    await decideRestock(managerA, pendingRestock, 503);
    await decideUse(o1, pendingUse, "approve", 503);
    await rawDb.$executeRawUnsafe(`ALTER TABLE "AppSetting" RENAME COLUMN "gf6_broken" TO "valueJson"`);
    assert.equal(await income(), incomeBefore); assert.equal(await stock(), stockBefore503);
    assert.equal((await prisma.drillReport.findUniqueOrThrow({ where: { id: pendingReport } })).approvalStatus, "SUBMITTED");

    // ---- Table missing (code before migration) -> defaults, no 500 ----
    await rawDb.$executeRawUnsafe(`ALTER TABLE "AppSetting" RENAME TO "gf6_hidden_settings"`);
    await decideReport(o1, pendingReport, "approve", 200);
    await decideRestock(managerA, pendingRestock, 403);
    await decideRestock(managerB, pendingRestock, 200);
    await decideUse(o1, pendingUse, "approve", 200);
    await rawDb.$executeRawUnsafe(`ALTER TABLE "gf6_hidden_settings" RENAME TO "AppSetting"`);
    console.log("GF-6 switches passed: defaults = GF-5 rules (S4 OFF keeps the second-Manager guard); S1-S5 each take effect on the next request and revert cleanly; S5 OFF lets O2 or a Manager approve Office's own requests; selfApproved audit extras; corrupt = stricter; read error = 503; missing table = defaults.");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
