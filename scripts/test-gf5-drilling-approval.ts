// GF-5 / Bore P1-1 + owner decisions A1, A1b, A7 and the 19:01 follow-up: Office, Manager and Admin
// approve drilling reports (including their own); field/staff/mechanic never approve; revenue only
// counts after approval; Office may still submit.
import assert from "node:assert/strict";
import { openGf5TestDb } from "./lib/gf5-route-test-harness";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

async function main() {
  const { prisma, user, request, call, params, baseFixtures } = await openGf5TestDb();
  const reports = await import("../src/app/api/drilling-reports/route");
  const status = await import("../src/app/api/drilling-reports/[reportId]/status/route");
  const spending = await import("../src/app/api/spending/summary/route");
  try {
    const [admin, manager, office, field, staff, mechanic] = await Promise.all([
      user("ADMIN"), user("MANAGER"), user("OFFICE"), user("FIELD"), user("STAFF"), user("MECHANIC")
    ]);
    const { project, rig, rate } = await baseFixtures();
    let hole = 0;
    const submit = async (actor: typeof office, meters: number) => (await call(reports.POST(await request("/api/drilling-reports", actor, {
      date: "2025-02-03", projectId: project.id, rigId: rig.id, holeNumber: `GF5-${++hole}`, areaLocation: "QA Site",
      fromMeter: 0, toMeter: meters, workHours: 2, billableLines: [{ itemCode: rate.itemCode, unit: rate.unit, quantity: meters }]
    })), 201, `${actor.role} submits drilling report`)).data as { id: string; approvalStatus: string };
    const decide = async (actor: typeof office, id: string, action: string, code: number, reason?: string) =>
      call(status.POST(await request(`/api/drilling-reports/${id}/status`, actor, { action, ...(reason ? { reason } : {}) }), params({ reportId: id })), code, `${actor.role} ${action}`);
    const income = async () => (await call(spending.GET(await request(`/api/spending/summary?projectId=${project.id}`, manager)), 200, "summary")).totals.income as number;

    // Field submits; field, staff and mechanic cannot approve or reject (own or anyone's).
    const fieldReport = await submit(field, 10);
    assert.equal(fieldReport.approvalStatus, "SUBMITTED");
    assert.equal(await income(), 0);
    await decide(field, fieldReport.id, "approve", 403);
    await decide(field, fieldReport.id, "reject", 403, "No reason");
    await decide(staff, fieldReport.id, "approve", 403);
    await decide(mechanic, fieldReport.id, "approve", 403);
    assert.equal((await prisma.drillReport.findUniqueOrThrow({ where: { id: fieldReport.id } })).approvalStatus, "SUBMITTED");
    assert.equal(await income(), 0);
    const staffReport = await submit(staff, 5);
    await decide(staff, staffReport.id, "approve", 403);

    // Office approves someone else's report: revenue counts only now. A second approve is 409.
    await decide(office, fieldReport.id, "approve", 200);
    assert.equal(await income(), 1000);
    await decide(office, fieldReport.id, "approve", 409);
    // Office still cannot reopen (elevated edit stays Admin/Manager).
    await decide(office, fieldReport.id, "reopen", 403);

    // A7 + A1b: Office submits its own report (SUBMITTED, no revenue) and may approve it.
    const officeReport = await submit(office, 20);
    assert.equal(officeReport.approvalStatus, "SUBMITTED");
    assert.equal(await income(), 1000);
    await decide(office, officeReport.id, "approve", 200);
    assert.equal(await income(), 3000);

    // 19:01 decision: a Manager may approve a report they wrote; Admin approval unchanged.
    const managerReport = await submit(manager, 3);
    await decide(manager, managerReport.id, "approve", 200);
    const adminReport = await submit(admin, 2);
    await decide(admin, adminReport.id, "approve", 200);
    // Office can reject with a reason.
    const toReject = await submit(field, 4);
    await decide(office, toReject.id, "reject", 200, "Wrong hole number");
    assert.equal(await income(), 3500);
    console.log("GF-5 drilling approval passed: Office/Manager/Admin approve (own included); field/staff/mechanic 403; revenue only after approval.");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
