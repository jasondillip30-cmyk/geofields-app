// Bore (block 4), existing members:
// 1. An invite to an address that is already an ACTIVE member of this company (by the account's sign-in email, or
//    the legacy row email) is refused up front on POST /api/invites and POST /api/employees: 409 ALREADY_MEMBER with
//    that member's Employees row id, no invite row, nothing sent. PENDING / REMOVED people, people of another
//    company only, and new addresses still get the usual 202.
// 2. An ACTIVE member who accepts an invite keeps their role (no session bump); the invite is used up; the response
//    says alreadyMemberRole and the audit row records it.
// 3. Every role change writes a change_role AuditLog row: an invite reactivating a REMOVED member or admitting a
//    PENDING one with a different role, approval with a different role, and the employee edit.
// 4. Accepting an invite or join link while signed in to another company works (was a 500).
// 5. Scout F8: an ACTIVE member using a join link gets alreadyMemberRole (no use counted); a PENDING one does not.
// Local disposable Postgres only.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { PrismaClient, type UserRole } from "@prisma/client";

import { PUT as putEmployee } from "../src/app/api/employees/[employeeId]/route";
import { POST as employeeInvite } from "../src/app/api/employees/route";
import { POST as acceptRoute } from "../src/app/api/invites/accept/route";
import { POST as invite } from "../src/app/api/invites/route";
import { POST as joinRoute } from "../src/app/api/join/accept/route";
import { POST as approve } from "../src/app/api/members/[membershipId]/approve/route";
import { setAccountMailerForTests } from "../src/lib/auth/accounts/mailer";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const base = new PrismaClient();
  let sent = 0;
  setAccountMailerForTests({ async send(mail) { if (mail.kind === "invite") sent += 1; } });
  const fx = memberFixtures(base);
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const B = await fx.company("cmp_mc_em_b", "Bravo");
    const admin = await fx.member(COMPANY_A, "admin", "ADMIN");
    const field = await fx.member(COMPANY_A, "field", "FIELD");
    const inactive = await fx.member(COMPANY_A, "inactive", "MECHANIC", { isActive: false });
    const pending = await fx.member(COMPANY_A, "pending", "FIELD", { status: "PENDING", isActive: false });
    const removed = await fx.member(COMPANY_A, "removed", "FIELD", { status: "REMOVED", isActive: false });
    await fx.member(B, "elsewhere", "OFFICE");
    const renamed = await fx.member(COMPANY_A, "renamed", "OFFICE");
    await base.account.update({ where: { id: renamed.accountId! }, data: { email: "renamed.new@example.invalid" } });
    const t = await fx.token(admin.id);

    // 1. Up front.
    const viaInvites = (email: string, role = "MANAGER") => fx.json(invite(fx.req("/api/invites", t, "POST", { email, role })));
    const viaEmployees = (email: string, role = "MANAGER") => fx.json(employeeInvite(fx.req("/api/employees", t, "POST", { email, role })));
    for (const [email, row, role] of [["field@example.invalid", field, "FIELD"], ["inactive@example.invalid", inactive, "MECHANIC"], ["renamed.new@example.invalid", renamed, "OFFICE"]] as const) {
      for (const send of [viaInvites, viaEmployees]) {
        const r = await send(email);
        assert.equal(r.status, 409, email);
        assert.equal(r.body?.code, "ALREADY_MEMBER");
        assert.equal(r.body?.employeeId, row.id);
        assert.equal(r.body?.role, role);
        assert.match(String(r.body?.message), /is already a member as .+\. Change their role from their Employees row instead\./);
      }
    }
    assert.equal(await base.userInvite.count(), 0, "no invite row for a member");
    assert.equal(sent, 0, "nothing sent to a member");
    for (const email of ["pending@example.invalid", "removed@example.invalid", "elsewhere@example.invalid", "new.person@example.invalid"]) {
      assert.equal((await viaInvites(email, "FIELD")).status, 202, email);
    }
    assert.equal(sent, 4);

    // 2. An ACTIVE member accepts an invite (one sent before they joined, say): role kept, invite used.
    const sha = (v: string) => createHash("sha256").update(v).digest("hex");
    const makeInvite = async (email: string, role: UserRole) => {
      const token = fx.newToken();
      await base.userInvite.updateMany({ where: { companyId: COMPANY_A, email, acceptedAt: null, revokedAt: null }, data: { revokedAt: new Date() } });
      const row = await base.userInvite.create({ data: { companyId: COMPANY_A, email, role, tokenHash: sha(token), expiresAt: new Date(Date.now() + 86_400_000), createdById: admin.id } });
      return { token, id: row.id };
    };
    const accept = async (membershipId: string, token: string) => fx.json(acceptRoute(fx.req("/api/invites/accept", await fx.token(membershipId, true), "POST", { token })));
    const fieldBefore = await base.user.findUniqueOrThrow({ where: { id: field.id }, select: { role: true, sessionVersion: true } });
    const stale = await makeInvite("field@example.invalid", "MANAGER");
    const accepted = await accept(field.id, stale.token);
    assert.equal(accepted.status, 200);
    assert.deepEqual(accepted.body, { membershipId: field.id, state: "active", alreadyMemberRole: "FIELD" });
    assert.deepEqual(await base.user.findUniqueOrThrow({ where: { id: field.id }, select: { role: true, sessionVersion: true } }), fieldBefore, "role and sessions kept");
    assert.ok((await base.userInvite.findUniqueOrThrow({ where: { id: stale.id } })).acceptedAt, "invite marked used");
    assert.equal((await accept(field.id, stale.token)).status, 400, "used invite is spent");
    const usedAudit = await base.auditLog.findFirstOrThrow({ where: { entityId: stale.id, action: "invite_accepted" } });
    assert.match(usedAudit.description ?? "", /already a member; their role stays field/);
    assert.equal(JSON.parse(usedAudit.afterValueJson!).alreadyMember, true);

    // 3. Role changes are audited.
    const roleRows = (id: string) => base.auditLog.findMany({ where: { entityId: id, action: "change_role" }, select: { beforeValueJson: true, afterValueJson: true } });
    const roles = async (id: string) => (await roleRows(id)).map((r) => [JSON.parse(r.beforeValueJson!).role, JSON.parse(r.afterValueJson!).role]);
    const back = await makeInvite("removed@example.invalid", "OFFICE");
    const r1 = await fx.json(acceptRoute(fx.req("/api/invites/accept", await fx.token(admin.id), "POST", { token: back.token })));
    assert.equal(r1.status, 400, "another account cannot use it");
    // The removed person signs in with a membership session of their own company; use a scratch company membership.
    const C = await fx.company("cmp_mc_em_c", "Charlie");
    const removedElsewhere = await base.user.create({ data: { companyId: C, email: "removed@example.invalid", fullName: "Fx removed", passwordHash: "account-login-only", role: "FIELD", accountId: removed.accountId } });
    const pendingElsewhere = await base.user.create({ data: { companyId: C, email: "pending@example.invalid", fullName: "Fx pending", passwordHash: "account-login-only", role: "FIELD", accountId: pending.accountId } });
    const r2 = await accept(removedElsewhere.id, back.token);
    assert.equal(r2.status, 200);
    assert.equal(r2.body?.alreadyMemberRole, undefined);
    assert.deepEqual(await roles(removed.id), [["FIELD", "OFFICE"]], "reactivation with another role is audited");
    const admit = await makeInvite("pending@example.invalid", "MECHANIC");
    assert.equal((await accept(pendingElsewhere.id, admit.token)).status, 200);
    assert.deepEqual(await roles(pending.id), [["FIELD", "MECHANIC"]], "invite admitting a PENDING member with another role is audited");

    const waiting = await fx.member(COMPANY_A, "waiting", "FIELD", { status: "PENDING", isActive: false });
    assert.equal((await approve(fx.req(`/api/members/${waiting.id}/approve`, t, "POST", { role: "OFFICE" }), fx.params({ membershipId: waiting.id }))).status, 200);
    assert.deepEqual(await roles(waiting.id), [["FIELD", "OFFICE"]], "approval with another role is audited");
    const sameRole = await fx.member(COMPANY_A, "same", "FIELD", { status: "PENDING", isActive: false });
    assert.equal((await approve(fx.req(`/api/members/${sameRole.id}/approve`, t, "POST", {}), fx.params({ membershipId: sameRole.id }))).status, 200);
    assert.deepEqual(await roles(sameRole.id), [], "no role change, no change_role row");

    assert.equal((await putEmployee(fx.req(`/api/employees/${field.id}`, t, "PUT", { fullName: "Fx field", role: "MECHANIC" }), fx.params({ employeeId: field.id }))).status, 200);
    assert.deepEqual(await roles(field.id), [["FIELD", "MECHANIC"]], "employee edit role change is audited");
    // Signed in to another company while accepting (found in block 4: this was a 500, nested company context).
    const joiner = await base.user.create({ data: { companyId: C, email: "joiner@example.invalid", fullName: "Fx joiner", passwordHash: "account-login-only", role: "FIELD", accountId: (await fx.account("joiner@example.invalid")).id } });
    const linkToken = fx.newToken();
    await base.joinLink.create({ data: { companyId: COMPANY_A, tokenHash: sha(linkToken), role: "FIELD", requiresApproval: false, expiresAt: new Date(Date.now() + 86_400_000), createdById: admin.id } });
    const joined = await fx.json(joinRoute(fx.req("/api/join/accept", await fx.token(joiner.id), "POST", { token: linkToken })));
    assert.equal(joined.status, 200, "join link from a company-C session");
    assert.equal(joined.body?.state, "pending", "Wave 1: a legacy no-approval link still lands PENDING");
    assert.equal(joined.body?.alreadyMemberRole, undefined, "a new member is not 'already a member'");
    // An Admin approves them (simulated here), so the "already a member" answer below can be tested.
    await base.user.update({ where: { id: String(joined.body?.membershipId) }, data: { status: "ACTIVE", isActive: true } });
    // 5. Scout F8: the same link used again by that (now ACTIVE) member: "already a member as <role>", no use counted.
    const usesBefore = (await base.joinLink.findUniqueOrThrow({ where: { tokenHash: sha(linkToken) } })).useCount;
    const again = await fx.json(joinRoute(fx.req("/api/join/accept", await fx.token(joiner.id), "POST", { token: linkToken })));
    assert.equal(again.status, 200);
    assert.deepEqual(again.body, { membershipId: joined.body?.membershipId, state: "active", alreadyMemberRole: "FIELD" });
    assert.equal((await base.joinLink.findUniqueOrThrow({ where: { tokenHash: sha(linkToken) } })).useCount, usesBefore, "no use counted");
    // A PENDING member (approval link) is told they are waiting, not "already a member".
    const approvalToken = fx.newToken();
    await base.joinLink.create({ data: { companyId: C, tokenHash: sha(approvalToken), role: "FIELD", requiresApproval: true, expiresAt: new Date(Date.now() + 86_400_000), createdById: (await base.user.create({ data: { companyId: C, email: "cadmin@example.invalid", fullName: "Fx cadmin", passwordHash: "account-login-only", role: "ADMIN", accountId: (await fx.account("cadmin@example.invalid")).id } })).id } });
    const asker = await fx.member(COMPANY_A, "asker", "FIELD");
    const ask1 = await fx.json(joinRoute(fx.req("/api/join/accept", await fx.token(asker.id), "POST", { token: approvalToken })));
    assert.equal(ask1.status, 200);
    assert.equal(ask1.body?.state, "pending");
    const ask2 = await fx.json(joinRoute(fx.req("/api/join/accept", await fx.token(asker.id), "POST", { token: approvalToken })));
    assert.deepEqual(ask2.body, { membershipId: ask1.body?.membershipId, state: "pending" }, "PENDING: no alreadyMemberRole");
    // The join page shows the existing message for it (shared with invites).
    assert.match(readFileSync("src/app/invite/join-shared.tsx", "utf8"), /payload\.alreadyMemberRole/);
    console.log("existing members passed: invites to members refused up front with their row; a member accepting keeps their role; every role change audited; a member using a join link is told their role");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
