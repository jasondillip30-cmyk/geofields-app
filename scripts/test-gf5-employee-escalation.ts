// GF-5 / Sentinel M2 + Scout F-4 + A5 + 19:01 decision: employee management cannot escalate access;
// only Managers/Admins can be safety reviewers; a reviewer may verify their own follow-up action.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { openGf5TestDb } from "./lib/gf5-route-test-harness";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

async function main() {
  const { prisma, user, request, call, params } = await openGf5TestDb();
  const employees = await import("../src/app/api/employees/route");
  const employeeEdit = await import("../src/app/api/employees/[employeeId]/route");
  const incidents = await import("../src/app/api/safety-incidents/route");
  const incident = await import("../src/app/api/safety-incidents/[incidentId]/route");
  try {
    const [admin, admin2, manager, manager2, office, field] = await Promise.all([
      user("ADMIN"), user("ADMIN", "admin2"), user("MANAGER"), user("MANAGER", "manager2"), user("OFFICE"), user("FIELD")
    ]);
    const newEmployee = (role: string, extra: object = {}) => ({
      // Spec 3.3: POST /api/employees is "create invite" (no password; 202 "Invite created. Copy its link and send it to the person.").
      email: `gf5-new-${randomUUID().slice(0, 8)}@example.invalid`, role, ...extra
    });
    type Row = Awaited<ReturnType<typeof user>>;
    const profile = (row: Row, extra: object = {}) => ({ fullName: row.fullName, role: row.role, isActive: row.isActive, isSafetyReviewer: row.isSafetyReviewer, ...extra });
    const put = async (actor: Row, target: Row, body: object, code: number, label: string) =>
      call(employeeEdit.PUT(await request(`/api/employees/${target.id}`, actor, body, "PUT"), params({ employeeId: target.id })), code, label);
    const roleOf = async (id: string) => (await prisma.user.findUniqueOrThrow({ where: { id } })).role;

    // M2: a Manager cannot create an Admin or promote anyone (self included) to Admin.
    await call(employees.POST(await request("/api/employees", manager, newEmployee("ADMIN"))), 403, "manager creates admin");
    await put(manager, manager, profile(manager, { role: "ADMIN" }), 403, "manager promotes self");
    await put(manager, field, profile(field, { role: "ADMIN" }), 403, "manager promotes field to admin");
    await put(manager, admin2, profile(admin2, { role: "FIELD" }), 403, "manager demotes admin");
    await put(manager, admin2, profile(admin2, { password: "synthetic-reset-" + randomUUID() }), 400, "manager resets admin password (refused for everyone: Sentinel should-fix 1)");
    await call(employeeEdit.DELETE(await request(`/api/employees/${admin2.id}`, manager, undefined, "DELETE"), params({ employeeId: admin2.id })), 403, "manager deletes admin");
    // M2 residual: a Manager may not edit, rename, or deactivate an Admin either.
    await put(manager, admin2, profile(admin2, { title: "Ops" }), 403, "manager edits admin title");
    await put(manager, admin2, profile(admin2, { fullName: "Renamed Admin" }), 403, "manager renames admin");
    await put(manager, admin2, profile(admin2, { phone: "555-0100" }), 403, "manager changes admin phone");
    await put(manager, admin2, profile(admin2, { isActive: false }), 403, "manager deactivates admin");
    const adminAfter = await prisma.user.findUniqueOrThrow({ where: { id: admin2.id } });
    assert.equal(adminAfter.role, "ADMIN");
    assert.equal(adminAfter.isActive, true);
    assert.equal(adminAfter.fullName, admin2.fullName);
    assert.equal(adminAfter.email, admin2.email);
    assert.equal(await prisma.user.count({ where: { email: { startsWith: "gf5-new-" } } }), 0, "invites create no User rows");
    assert.equal(await roleOf(manager.id), "MANAGER");
    assert.equal(await roleOf(field.id), "FIELD");
    // Nobody changes their own role, Admin included.
    await put(admin, admin, profile(admin, { role: "MANAGER" }), 403, "admin changes own role");
    await put(manager, manager, profile(manager, { role: "FIELD" }), 403, "manager changes own role");
    // Normal management still works.
    await call(employees.POST(await request("/api/employees", manager, newEmployee("FIELD"))), 202, "manager invites field");
    await put(manager, field, profile(field, { role: "MECHANIC" }), 200, "manager changes field to mechanic");
    await call(employees.POST(await request("/api/employees", admin, newEmployee("ADMIN"))), 202, "admin invites admin");
    // Spec 3.3 rule 2: only an Admin gives the Manager role or changes a Manager's role / active state.
    await call(employees.POST(await request("/api/employees", manager, newEmployee("MANAGER"))), 403, "manager invites manager");
    await put(manager, field, profile(field, { role: "MANAGER" }), 403, "manager promotes to manager");
    await put(manager, manager2, profile(manager2, { role: "FIELD" }), 403, "manager demotes manager");
    await put(manager, manager2, profile(manager2, { isActive: false }), 403, "manager deactivates manager");
    // Rule 3: nobody changes their own active state.
    await put(admin, admin, profile(admin, { isActive: false }), 403, "admin deactivates self");
    await put(admin, manager2, profile(manager2, { role: "ADMIN" }), 200, "admin promotes manager2");
    await put(admin, manager2, profile(manager2, { role: "MANAGER" }), 200, "admin demotes manager2 back");
    // Admins are unaffected: an Admin may still edit or deactivate another Admin.
    await put(admin, admin2, profile(admin2, { title: "Ops", phone: "555-0100" }), 200, "admin edits admin profile");
    await put(admin, admin2, profile(admin2, { isActive: false }), 200, "admin deactivates admin");
    await put(admin, admin2, profile(admin2, { isActive: true }), 200, "admin reactivates admin");

    // F-4: nobody appoints themselves as a safety reviewer.
    await put(manager, manager, profile(manager, { isSafetyReviewer: true }), 403, "manager self-grants reviewer");
    await put(admin, admin, profile(admin, { isSafetyReviewer: true }), 403, "admin self-grants reviewer");
    assert.equal((await prisma.user.findUniqueOrThrow({ where: { id: manager.id } })).isSafetyReviewer, false);
    // A5: Office can never be a reviewer.
    await call(employees.POST(await request("/api/employees", admin, newEmployee("OFFICE", { isSafetyReviewer: true }))), 400, "reviewer flag on invite (given after joining)");
    await put(admin, office, profile(office, { isSafetyReviewer: true }), 400, "office reviewer on edit");
    // Another Manager appoints manager2; manager2 may remove their own flag later.
    const granted = await put(manager, manager2, profile(manager2, { isSafetyReviewer: true }), 200, "manager appoints manager2");
    assert.equal(granted.data.isSafetyReviewer, true);

    // 19:01 decision: a reviewer may verify a follow-up action they own and completed.
    const reported = await call(incidents.POST(await request("/api/safety-incidents", field, {
      submissionKey: randomUUID(), offlineOwnerId: field.id, kind: "NEAR_MISS", occurredAt: new Date().toISOString(),
      location: "GF5 workshop", description: "Synthetic near miss", injuryObserved: false
    })), 201, "field reports incident");
    const ctx = params({ incidentId: reported.id });
    const patch = async (actor: Row, command: string, revision: number, extra: object, code = 200) =>
      call(incident.PATCH(await request(`/api/safety-incidents/${reported.id}`, actor, { command, revision, ...extra }, "PATCH"), ctx), code, `${command} by ${actor.role}`);
    await patch(manager2, "TRIAGE", 0, { confirmedImpact: "NO_INJURY", highPotential: false });
    await patch(manager2, "ADD_ACTION", 1, { ownerId: manager2.id, task: "Fit a guard", dueDate: "2027-01-04" });
    const detail = await call(incident.GET(await request(`/api/safety-incidents/${reported.id}`, manager2), ctx), 200, "reviewer detail");
    const actionId = detail.incident.actions[0].id;
    await patch(manager2, "COMPLETE_ACTION", 2, { actionId, evidence: "Guard fitted" });
    await patch(manager2, "VERIFY_ACTION", 3, { actionId, evidence: "Checked my own fix" });
    const verified = await call(incident.GET(await request(`/api/safety-incidents/${reported.id}`, manager2), ctx), 200, "reviewer detail after verify");
    assert.equal(verified.incident.actions[0].state, "VERIFIED");
    // A Manager without the flag still cannot verify.
    await patch(manager, "VERIFY_ACTION", 4, { actionId, evidence: "Not a reviewer" }, 404);
    await put(manager2, manager2, profile(manager2, { isSafetyReviewer: false }), 200, "reviewer removes own flag");
    console.log("GF-5 employee escalation passed: Managers cannot create, promote, demote, re-password, edit, deactivate or delete Admins; Admins still can; no self role change, no self reviewer grant, Office never reviewer, reviewer may verify own action.");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
