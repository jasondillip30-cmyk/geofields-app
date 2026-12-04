// GF-5 / Sentinel L1 + A6: audit rows are server-written only, and Office never reads pay or
// employee-access history from GET /api/audit-logs.
import assert from "node:assert/strict";
import { openGf5TestDb } from "./lib/gf5-route-test-harness";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

async function main() {
  const { prisma, user, request, call, params, baseFixtures } = await openGf5TestDb();
  const auditLogs = await import("../src/app/api/audit-logs/route");
  const labor = await import("../src/app/api/projects/[projectId]/labor-entries/route");
  const employeeEdit = await import("../src/app/api/employees/[employeeId]/route");
  try {
    // (1) No client write endpoint exists any more.
    assert.equal("POST" in auditLogs, false, "POST /api/audit-logs must not be exported");
    assert.equal(Object.keys(auditLogs).filter((key) => /^(POST|PUT|PATCH|DELETE)$/.test(key)).length, 0);

    const [admin, manager, manager2, office, field, mechanic] = await Promise.all([
      user("ADMIN"), user("MANAGER"), user("MANAGER", "manager2"), user("OFFICE"), user("FIELD"), user("MECHANIC")
    ]);
    const { project } = await baseFixtures();
    await call(labor.POST(await request(`/api/projects/${project.id}/labor-entries`, manager, {
      workDate: "2025-01-05", hoursWorked: 8, hourlyRate: 17.25, personLabel: "GF5 Audit Person", crewRole: "Driller"
    }), params({ projectId: project.id })), 201, "manager labor entry");
    await call(employeeEdit.PUT(await request(`/api/employees/${manager2.id}`, manager, {
      fullName: manager2.fullName, email: manager2.email, role: "MANAGER", isActive: true, isSafetyReviewer: true
    }, "PUT"), params({ employeeId: manager2.id })), 200, "grant reviewer");
    await prisma.auditLog.create({ data: { module: "drilling_reports", entityType: "drilling_report", entityId: "gf5-r1", action: "approve", actorName: "GF5" } });
    await prisma.auditLog.create({ data: {
      module: "expenses", entityType: "expense", entityId: "gf5-e1", action: "approve", actorName: "GF5",
      afterValueJson: JSON.stringify({ category: "Labor", amount: 999.99 })
    } });

    // Scout F2: drilling replace history carries billing figures; only roles the cost toggle allows read them.
    await prisma.auditLog.create({ data: {
      module: "drilling-replace", entityType: "drilling-summary", entityId: "gf5-ds1", action: "replace", actorName: "GF5",
      beforeValueJson: JSON.stringify({ billable_amount: "8765.43", billable_basis: "PER_METER", metres: "10.00" }),
      afterValueJson: JSON.stringify({ batch: "drl-x", changes: [{ field: "billable_amount", old: "8765.43", new: "9651.08" }, { field: "metres", old: "10.00", new: "12.00" }], unitRate: 1930.215 })
    } });
    // dec4 §1: with the default cost toggle (ON for Admin, Manager, Office) all three see them; hidden for a role, that role does not.
    for (const actor of [admin, manager, office]) {
      const ds = await call(auditLogs.GET(await request("/api/audit-logs?entityType=drilling-summary", actor)), 200, `${actor.role} default`);
      assert.match(JSON.stringify(ds.data), /8765\.43/, `${actor.role}: costs ON by default`);
    }
    await prisma.costVisibilitySetting.createMany({ data: [{ role: "MANAGER", visible: false }, { role: "OFFICE", visible: false }] as never });
    for (const actor of [manager, office]) {
      const ds = await call(auditLogs.GET(await request("/api/audit-logs?entityType=drilling-summary", actor)), 200, `${actor.role} drilling history`);
      const text = JSON.stringify(ds.data);
      assert.doesNotMatch(text, /8765\.43|9651\.08|PER_METER|1930\.215/, `${actor.role}: no cost figures`);
      assert.equal(ds.data[0].beforeValue.billable_amount, "hidden");
      assert.equal(ds.data[0].beforeValue.metres, "10.00", "operational values stay");
      assert.deepEqual(ds.data[0].afterValue.changes[0], { field: "billable_amount", old: "hidden", new: "hidden" });
      assert.deepEqual(ds.data[0].afterValue.changes[1], { field: "metres", old: "10.00", new: "12.00" });
    }
    const adminDs = await call(auditLogs.GET(await request("/api/audit-logs?entityType=drilling-summary", admin)), 200, "admin drilling history");
    assert.match(JSON.stringify(adminDs.data), /8765\.43.*9651\.08/s, "Admin sees the billing figures");
    await prisma.costVisibilitySetting.deleteMany({});

    // (2) Roles without reports:view get 403; Office reads a restricted, redacted feed.
    for (const actor of [field, mechanic]) await call(auditLogs.GET(await request("/api/audit-logs", actor)), 403, actor.role);
    await call(auditLogs.GET(await request("/api/audit-logs", null)), 401, "anonymous");
    const officeFeed = await call(auditLogs.GET(await request("/api/audit-logs", office)), 200, "office audit log");
    const officeText = JSON.stringify(officeFeed.data);
    assert.doesNotMatch(officeText, /17\.25|GF5 Audit Person|999\.99|hourlyRate|personLabel/);
    const officeTypes = officeFeed.data.map((row: { entityType: string }) => row.entityType);
    assert.ok(!officeTypes.includes("project_labor_entry"));
    assert.ok(!officeFeed.data.some((row: { module: string }) => row.module === "employees"));
    assert.ok(officeTypes.includes("drilling_report"), "Office still sees operational history");
    const officeExpense = officeFeed.data.find((row: { entityId: string }) => row.entityId === "gf5-e1");
    assert.equal(officeExpense.afterValue.amount, "hidden");
    const explicit = await call(auditLogs.GET(await request("/api/audit-logs?entityType=project_labor_entry", office)), 200, "office explicit filter");
    assert.equal(explicit.data.length, 0);

    // Admin/Manager keep the full history.
    for (const actor of [admin, manager]) {
      const feed = await call(auditLogs.GET(await request("/api/audit-logs", actor)), 200, actor.role);
      const text = JSON.stringify(feed.data);
      assert.match(text, /17\.25/);
      assert.match(text, /grant_safety_reviewer/);
      assert.match(text, /999\.99/);
    }
    console.log("GF-5 audit-log lockdown passed: no client audit writes; Office feed excludes pay/employee rows and redacts pay; Admin/Manager full.");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
