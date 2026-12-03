// Sentinel B2-12 / spec 3.3 items 3 and 6: remove, leave and deny end a membership without deleting the row
// (status REMOVED, inactive, removedAt, membership sessionVersion bumped, LoginSession rows revoked, audited).
// Rule 2 (only an Admin removes an Admin or Manager), rule 3 (nobody removes themselves; they leave), rule 4 (the
// last ACTIVE Admin cannot be removed or leave, also under two parallel leaves), reviewers first lose the flag.
// DELETE /api/employees/[id] removes (ACTIVE) or denies (PENDING); it never hard-deletes. Leaving one company
// leaves the person's other companies alone. Local disposable Postgres only, synthetic data.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";

import { GET as getSession } from "../src/app/api/auth/session/route";
import { DELETE as deleteEmployee } from "../src/app/api/employees/[employeeId]/route";
import { POST as approve } from "../src/app/api/members/[membershipId]/approve/route";
import { POST as deny } from "../src/app/api/members/[membershipId]/deny/route";
import { POST as remove } from "../src/app/api/members/[membershipId]/remove/route";
import { POST as leave } from "../src/app/api/members/leave/route";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const B = await fx.company("cmp_mc_rl_b", "Other Co");
    const admin = await fx.member(COMPANY_A, "admin", "ADMIN");
    const admin2 = await fx.member(COMPANY_A, "admin2", "ADMIN");
    const manager = await fx.member(COMPANY_A, "manager", "MANAGER");
    const manager2 = await fx.member(COMPANY_A, "manager2", "MANAGER");
    const field = await fx.member(COMPANY_A, "field", "FIELD");
    const office = await fx.member(COMPANY_A, "office", "OFFICE");
    const leaver = await fx.member(COMPANY_A, "leaver", "FIELD");
    const leaverB = await fx.member(B, "leaver", "FIELD"); // same account, second company
    const pending = await fx.member(COMPANY_A, "pending", "FIELD", { status: "PENDING", isActive: false });
    const pending2 = await fx.member(COMPANY_A, "pending2", "OFFICE", { status: "PENDING", isActive: false });
    await base.user.update({ where: { id: manager2.id }, data: { isSafetyReviewer: true } });

    const t = (id: string) => fx.token(id);
    const sessionStatus = async (id: string) => (await getSession(fx.req("/api/auth/session", await t(id)))).status;
    const call = async (handler: typeof remove, actor: string, target: string, path: string) =>
      fx.json(handler(fx.req(`/api/members/${target}/${path}`, await t(actor), "POST", {}), fx.params({ membershipId: target })));
    const doRemove = (actor: string, target: string) => call(remove, actor, target, "remove");
    const doDeny = (actor: string, target: string) => call(deny, actor, target, "deny");
    const doLeave = async (actor: string) => fx.json(leave(fx.req("/api/members/leave", await t(actor), "POST", {})));
    const row = (id: string) => base.user.findUniqueOrThrow({ where: { id }, select: { status: true, isActive: true, removedAt: true, sessionVersion: true, isSafetyReviewer: true } });
    const audits = (id: string) => base.auditLog.findMany({ where: { entityId: id }, select: { action: true } }).then((r) => r.map((a) => a.action).sort());
    const liveSessions = (id: string) => base.loginSession.count({ where: { membershipId: id, revokedAt: null } });

    // Remove: Manager removes a Field member.
    assert.equal(await sessionStatus(field.id), 200);
    const before = await row(field.id);
    const removed = await doRemove(manager.id, field.id);
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    const after = await row(field.id);
    assert.equal(after.status, "REMOVED");
    assert.equal(after.isActive, false);
    assert.ok(after.removedAt);
    assert.ok(after.sessionVersion > before.sessionVersion, "membership sessionVersion bumped");
    assert.equal(await liveSessions(field.id), 0, "LoginSession rows revoked");
    assert.equal(await sessionStatus(field.id), 401, "removed member loses access at once");
    assert.deepEqual(await audits(field.id), ["remove_member"]);
    assert.equal((await doRemove(manager.id, field.id)).status, 404, "already removed");

    // Rule 2, rule 3, reviewer, PENDING.
    assert.equal((await doRemove(manager.id, admin.id)).status, 403, "Manager cannot remove an Admin");
    assert.equal((await doRemove(manager.id, manager2.id)).status, 403, "Manager cannot remove a Manager");
    assert.equal((await doRemove(manager.id, manager.id)).status, 403, "nobody removes themselves");
    assert.equal((await doRemove(office.id, field.id)).status, 403, "Office cannot manage members");
    assert.equal((await doRemove(admin.id, manager2.id)).status, 409, "safety reviewer access goes first");
    assert.equal((await doRemove(admin.id, pending.id)).status, 409, "PENDING is denied, not removed");
    assert.equal((await row(manager2.id)).status, "ACTIVE");

    // Deny a PENDING member.
    assert.equal((await doDeny(manager.id, office.id)).status, 409, "only PENDING can be denied");
    const denied = await doDeny(manager.id, pending.id);
    assert.equal(denied.status, 200);
    assert.deepEqual({ ...(await row(pending.id)), removedAt: null, sessionVersion: 0 }, { status: "REMOVED", isActive: false, removedAt: null, sessionVersion: 0, isSafetyReviewer: false });
    assert.deepEqual(await audits(pending.id), ["membership_denied"]);
    assert.equal((await fx.json(approve(fx.req(`/api/members/${pending.id}/approve`, await t(admin.id), "POST", {}), fx.params({ membershipId: pending.id })))).status, 409, "a denied request cannot be approved");

    // DELETE never hard-deletes: PENDING -> deny, ACTIVE -> remove.
    const del = async (target: string) => (await deleteEmployee(fx.req(`/api/employees/${target}`, await t(admin.id), "DELETE"), fx.params({ employeeId: target }))).status;
    assert.equal(await del(pending2.id), 200);
    assert.equal((await row(pending2.id)).status, "REMOVED");
    assert.deepEqual(await audits(pending2.id), ["membership_denied"]);
    assert.equal(await del(office.id), 200);
    assert.equal((await row(office.id)).status, "REMOVED");
    assert.equal(await base.user.count({ where: { id: { in: [pending2.id, office.id] } } }), 2, "rows kept");

    // Leave: the company of the session only; other companies untouched.
    assert.equal(await sessionStatus(leaverB.id), 200);
    const gone = await doLeave(leaver.id);
    assert.equal(gone.status, 200);
    assert.equal((await row(leaver.id)).status, "REMOVED");
    assert.equal(await sessionStatus(leaver.id), 401);
    assert.equal(await sessionStatus(leaverB.id), 200, "the person's other company still works");
    assert.equal((await row(leaverB.id)).status, "ACTIVE");
    assert.deepEqual(await audits(leaver.id), ["leave_company"]);

    // A reviewer may leave; the flag goes with the membership (audited).
    assert.equal((await doLeave(manager2.id)).status, 200);
    assert.equal((await row(manager2.id)).isSafetyReviewer, false);
    assert.deepEqual(await audits(manager2.id), ["leave_company", "revoke_safety_reviewer"]);

    // Last-Admin guard: two Admins leave in parallel -> exactly one leaves; the last one cannot leave or be removed.
    const both = await Promise.all([doLeave(admin.id), doLeave(admin2.id)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], JSON.stringify(both.map((r) => r.body)));
    const last = both[0].status === 409 ? admin : admin2;
    assert.equal((await row(last.id)).status, "ACTIVE");
    assert.equal((await doLeave(last.id)).status, 409);
    assert.equal((await doRemove(last.id, last.id)).status, 403);
    assert.equal(await base.user.count({ where: { companyId: COMPANY_A, role: "ADMIN", status: "ACTIVE", isActive: true } }), 1);
    console.log("member remove/leave/deny passed: rows kept as REMOVED, msv bump + LoginSession revoke, audit, rules 2-4, reviewer first, DELETE soft, other companies untouched");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
