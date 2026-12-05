// Give up admin (Jason, Dec 5; spec multi-company.md 3.3 rules 3-5): POST /api/members/step-down. An Admin steps
// down to another role only while another ACTIVE Admin stays; the last Admin is refused (409, clear message, the
// GET state tells the panel). Race-safe: the company's active Admin rows are locked FOR UPDATE in one transaction,
// so two parallel step-downs (and two Admins demoting each other) leave exactly one Admin. Same guard on role
// changes, deactivation and removal by others. Membership sessionVersion bumped (old token dead, a new one issued),
// AuditLog admin_step_down + change_role, reviewer flag dropped when the new role cannot hold it. Disposable PG only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import type { NextResponse } from "next/server";

import { GET as stateRoute, POST as stepDownRoute } from "../src/app/api/members/step-down/route";
import { PUT as updateEmployee } from "../src/app/api/employees/[employeeId]/route";
import { POST as removeRoute } from "../src/app/api/members/[membershipId]/remove/route";
import { GET as getSession } from "../src/app/api/auth/session/route";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { memberFixtures } from "./lib/mc-member-fixtures";

const LAST_ADMIN = "This company needs at least one active Admin. Make someone else an Admin first.";

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const X = await fx.company("cmp_sd_x", "Step Down X");
    const a1 = await fx.member(X, "sd-a1", "ADMIN");
    const a2 = await fx.member(X, "sd-a2", "ADMIN");
    const a3 = await fx.member(X, "sd-a3", "ADMIN");
    const mgr = await fx.member(X, "sd-mgr", "MANAGER");
    await base.user.update({ where: { id: a1.id }, data: { isSafetyReviewer: true } });

    const t = (id: string, fresh = false) => fx.token(id, fresh);
    const state = async (id: string) => (await fx.json(stateRoute(fx.req("/api/members/step-down", await t(id))))).body?.data;
    const stepDown = async (id: string, role: unknown, token?: string) => {
      const r = await stepDownRoute(fx.req("/api/members/step-down", token ?? (await t(id)), "POST", { role }));
      return { status: r.status, body: (await r.json().catch(() => null)) as Record<string, any> | null, cookie: (r as NextResponse).cookies?.get("gf_session")?.value }; // eslint-disable-line @typescript-eslint/no-explicit-any
    };
    const row = (id: string) => base.user.findUniqueOrThrow({ where: { id }, select: { role: true, sessionVersion: true, isSafetyReviewer: true, isActive: true, status: true } });
    const admins = (companyId: string) => base.user.count({ where: { companyId, role: "ADMIN", status: "ACTIVE", isActive: true } });
    const audits = (id: string) => base.auditLog.findMany({ where: { entityId: id }, select: { action: true } }).then((r) => r.map((a) => a.action).sort());
    const sessionStatus = async (token: string) => (await getSession(fx.req("/api/auth/session", token))).status;

    assert.deepEqual(await state(a1.id), { isAdmin: true, otherActiveAdmins: 2, canStepDown: true });
    assert.deepEqual(await state(mgr.id), { isAdmin: false, otherActiveAdmins: 3, canStepDown: false });
    assert.equal((await stepDown(mgr.id, "OFFICE")).status, 403, "only an Admin steps down");
    assert.equal((await stepDown(a1.id, "ADMIN")).status, 400, "must pick another role");
    assert.equal((await stepDown(a1.id, "STAFF")).status, 400, "STAFF only exists in company #1");
    assert.equal((await stepDown(a1.id, "nonsense")).status, 400);

    // Step down with others left: role, msv bump, audit, reviewer flag dropped, session re-issued.
    const oldToken = await t(a1.id);
    const before = await row(a1.id);
    const done = await stepDown(a1.id, "FIELD", oldToken);
    assert.equal(done.status, 200, JSON.stringify(done.body));
    const after = await row(a1.id);
    assert.equal(after.role, "FIELD");
    assert.ok(after.sessionVersion > before.sessionVersion, "membership sessionVersion bumped");
    assert.equal(after.isSafetyReviewer, false, "Field cannot be a safety reviewer");
    assert.deepEqual(await audits(a1.id), ["admin_step_down", "change_role", "revoke_safety_reviewer"]);
    assert.equal(await sessionStatus(oldToken), 401, "old token stops working");
    assert.ok(done.cookie, "a new session is issued");
    assert.equal(await sessionStatus(done.cookie!), 200, "new session with the new role works");
    assert.equal(await admins(X), 2);

    // Concurrent race: the two remaining Admins step down at the same moment -> exactly one Admin is left.
    const [ta2, ta3] = [await t(a2.id), await t(a3.id)];
    const race = await Promise.all([stepDown(a2.id, "MANAGER", ta2), stepDown(a3.id, "MANAGER", ta3)]);
    assert.deepEqual(race.map((r) => r.status).sort(), [200, 409], JSON.stringify(race.map((r) => r.body)));
    assert.equal(await admins(X), 1, "never zero Admins");
    const lastAdmin = race[0].status === 409 ? a2 : a3;
    const refused = race.find((r) => r.status === 409)!;
    assert.equal(refused.body?.message, LAST_ADMIN, "clear message");

    // The last Admin: the panel says why, the API refuses.
    assert.deepEqual(await state(lastAdmin.id), { isAdmin: true, otherActiveAdmins: 0, canStepDown: false });
    const last = await stepDown(lastAdmin.id, "MANAGER");
    assert.equal(last.status, 409);
    assert.equal(last.body?.message, LAST_ADMIN);
    assert.equal((await row(lastAdmin.id)).role, "ADMIN");

    // Same guard by others: a Manager cannot demote, deactivate or remove the last Admin; and nobody else can.
    const put = async (actor: string, target: string, body: Record<string, unknown>) =>
      fx.json(updateEmployee(fx.req(`/api/employees/${target}`, await t(actor, true), "PUT", { fullName: "Fx name", ...body }), fx.params({ employeeId: target })));
    assert.equal((await put(mgr.id, lastAdmin.id, { role: "FIELD" })).status, 403);
    assert.equal((await put(mgr.id, lastAdmin.id, { isActive: false })).status, 403);
    assert.equal((await fx.json(removeRoute(fx.req(`/api/members/${lastAdmin.id}/remove`, await t(mgr.id, true), "POST", {}), fx.params({ membershipId: lastAdmin.id })))).status, 403);
    assert.equal(await admins(X), 1);

    // Two Admins demoting each other at once (role change by others): exactly one Admin remains.
    const Y = await fx.company("cmp_sd_y", "Step Down Y");
    const b1 = await fx.member(Y, "sd-b1", "ADMIN");
    const b2 = await fx.member(Y, "sd-b2", "ADMIN");
    const [tb1, tb2] = [await t(b1.id), await t(b2.id)];
    const cross = await Promise.all([
      fx.json(updateEmployee(fx.req(`/api/employees/${b2.id}`, tb1, "PUT", { fullName: "B2", role: "MANAGER" }), fx.params({ employeeId: b2.id }))),
      fx.json(updateEmployee(fx.req(`/api/employees/${b1.id}`, tb2, "PUT", { fullName: "B1", role: "MANAGER" }), fx.params({ employeeId: b1.id })))
    ]);
    assert.equal(cross.filter((r) => r.status === 200).length, 1, JSON.stringify(cross.map((r) => r.body)));
    assert.equal(await admins(Y), 1, "cross demotion leaves exactly one Admin");
    // Deactivation by another Admin while two are active is allowed; then the guard holds for the last one.
    const Z = await fx.company("cmp_sd_z", "Step Down Z");
    const z1 = await fx.member(Z, "sd-z1", "ADMIN");
    const z2 = await fx.member(Z, "sd-z2", "ADMIN");
    assert.equal((await put(z1.id, z2.id, { isActive: false })).status, 200, "an Admin deactivates another Admin while one stays");
    assert.equal((await stepDown(z1.id, "MANAGER")).status, 409, "an inactive Admin does not count as the other Admin");
    assert.equal(await admins(Z), 1);
    // Other companies are untouched by all of this.
    assert.equal(await admins(Y), 1);
    console.log("admin step-down passed: 2+ Admins step down (msv bump, new session, audit, reviewer dropped), last Admin refused (UI state + API 409), parallel step-down race and cross demotion leave exactly one Admin, guard on demote/deactivate/remove by others");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
