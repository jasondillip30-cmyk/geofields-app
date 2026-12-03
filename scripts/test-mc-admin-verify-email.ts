// Sentinel S5: a Manager's approval does not verify an email; an ADMIN can then mark the email of an ACTIVE member of their own company
// verified: Admin only, own company only (404 across companies), not for yourself, not for PENDING or shared accounts, one transaction
// with its audit row (email_verified_by_admin), live verification codes revoked, idempotent refusal when already verified.
// Local disposable Postgres only.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";

import { GET as listEmployees } from "../src/app/api/employees/route";
import { POST as approve } from "../src/app/api/members/[membershipId]/approve/route";
import { POST as verify } from "../src/app/api/members/[membershipId]/verify-email/route";
import { acceptJoinLink } from "../src/lib/auth/accounts/joining";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const B = "cmp_mc_verifyemail_b";
const sha = (v: string) => createHash("sha256").update(v).digest("hex");

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  try {
    await fx.company(B, "MC VerifyEmail B");
    const adminA = await fx.member(COMPANY_A, "ve-admin-a", "ADMIN");
    const managerA = await fx.member(COMPANY_A, "ve-manager-a", "MANAGER");
    const adminB = await fx.member(B, "ve-admin-b", "ADMIN");
    const [tAdminA, tManagerA, tAdminB] = await Promise.all([fx.token(adminA.id), fx.token(managerA.id), fx.token(adminB.id)]);
    const future = new Date(Date.now() + 86_400_000);
    const doVerify = (token: string, membershipId: string) => fx.json(verify(fx.req(`/api/members/${membershipId}/verify-email`, token, "POST", {}), fx.params({ membershipId })));
    const audits = () => base.auditLog.findMany({ where: { action: "email_verified_by_admin" } });
    const verifiedAt = async (accountId: string) => (await base.account.findUniqueOrThrow({ where: { id: accountId } })).emailVerifiedAt;

    // A member approved by a MANAGER: ACTIVE, still unverified (the Manager's approval does not verify).
    const linkToken = randomBytes(32).toString("base64url");
    await base.joinLink.create({ data: { companyId: COMPANY_A, tokenHash: sha(linkToken), role: "FIELD", requiresApproval: true, expiresAt: future, createdById: adminA.id } });
    const person = await fx.account("ve-person@example.invalid", false);
    await base.accountToken.create({ data: { kind: "VERIFY_EMAIL", accountId: person.id, email: person.email, linkTokenHash: sha("ve-person-link"), codeHash: "x", expiresAt: future } });
    assert.equal((await acceptJoinLink(person.id, linkToken)).ok, true);
    const membership = await base.user.findFirstOrThrow({ where: { companyId: COMPANY_A, accountId: person.id } });
    const approved = await fx.json(approve(fx.req(`/api/members/${membership.id}/approve`, tManagerA, "POST", {}), fx.params({ membershipId: membership.id })));
    assert.equal(approved.status, 200);
    assert.equal(await verifiedAt(person.id), null, "a Manager's approval leaves the email unverified");

    // The list tells the Employees page which members are unverified.
    const list = await fx.json(listEmployees(fx.req("/api/employees", tAdminA)));
    const row = (list.body!.data as Array<{ id: string; emailVerified: boolean }>).find((e) => e.id === membership.id);
    assert.equal(row?.emailVerified, false);
    assert.equal((list.body!.data as Array<{ id: string; emailVerified: boolean }>).find((e) => e.id === adminA.id)?.emailVerified, true);

    // 1. Refusals change nothing: Manager 403, an Admin of B 404, yourself 404, a PENDING member 409, a shared account 409.
    assert.equal((await doVerify(tManagerA, membership.id)).status, 403, "a Manager cannot verify");
    assert.equal((await doVerify(tAdminB, membership.id)).status, 404, "another company's Admin cannot reach this member");
    assert.equal((await doVerify(tAdminA, adminA.id)).status, 404, "not for yourself");
    const pending = await fx.member(COMPANY_A, "ve-pending", "FIELD", { status: "PENDING", isActive: false });
    await base.account.update({ where: { email: "ve-pending@example.invalid" }, data: { emailVerifiedAt: null } });
    assert.equal((await doVerify(tAdminA, pending.id)).status, 409, "a PENDING member is approved, not verified here");
    const shared = await fx.member(COMPANY_A, "ve-shared", "FIELD");
    await base.account.update({ where: { email: "ve-shared@example.invalid" }, data: { emailVerifiedAt: null } });
    await base.user.create({ data: { companyId: B, email: "ve-shared@example.invalid", fullName: "Shared in B", passwordHash: "account-login-only", role: "FIELD", accountId: shared.accountId } });
    assert.equal((await doVerify(tAdminA, shared.id)).status, 409, "an account that is also in another company is refused");
    assert.equal(await verifiedAt(person.id), null);
    assert.equal(await verifiedAt(shared.accountId!), null);
    assert.equal((await audits()).length, 0, "no audit row for a refusal");
    assert.equal(await base.accountToken.count({ where: { accountId: person.id, kind: "VERIFY_EMAIL", usedAt: null, revokedAt: null } }), 1, "refusals keep the live code");

    // 2. The Admin of the same company verifies it: verified, live code revoked, one audit row naming actor, account, company, membership.
    const ok = await doVerify(tAdminA, membership.id);
    assert.deepEqual([ok.status, ok.body!.data], [200, { id: membership.id, emailVerified: true }]);
    assert.ok(await verifiedAt(person.id));
    assert.equal(await base.accountToken.count({ where: { accountId: person.id, kind: "VERIFY_EMAIL", usedAt: null, revokedAt: null } }), 0);
    const rows = await audits();
    assert.equal(rows.length, 1);
    assert.deepEqual([rows[0].companyId, rows[0].actorId, rows[0].actorRole, rows[0].entityId], [COMPANY_A, adminA.id, "ADMIN", membership.id]);
    assert.deepEqual(JSON.parse(rows[0].afterValueJson ?? "{}"), { accountId: person.id, companyId: COMPANY_A, membershipId: membership.id, revokedVerificationRows: 1 });
    assert.equal((await fx.json(listEmployees(fx.req("/api/employees", tAdminA)))).body!.data.find((e: { id: string }) => e.id === membership.id).emailVerified, true);

    // 3. Again: 409, nothing new audited.
    assert.equal((await doVerify(tAdminA, membership.id)).status, 409);
    assert.equal((await audits()).length, 1);

    // 4. One transaction with the audit row: when the audit insert fails, the verification is rolled back.
    const other = await fx.member(COMPANY_A, "ve-other", "FIELD");
    await base.account.update({ where: { email: "ve-other@example.invalid" }, data: { emailVerifiedAt: null } });
    await base.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION mc_fail_verify_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."action" = 'email_verified_by_admin' THEN RAISE EXCEPTION 'forced audit failure'; END IF; RETURN NEW; END $$`);
    await base.$executeRawUnsafe(`CREATE TRIGGER mc_fail_verify_audit_trg BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION mc_fail_verify_audit()`);
    try {
      assert.notEqual((await doVerify(tAdminA, other.id).catch(() => ({ status: 500 }))).status, 200);
    } finally {
      await base.$executeRawUnsafe(`DROP TRIGGER mc_fail_verify_audit_trg ON "AuditLog"`);
      await base.$executeRawUnsafe(`DROP FUNCTION mc_fail_verify_audit()`);
    }
    assert.equal(await verifiedAt(other.accountId!), null, "audit failed: the account is still unverified");
    assert.equal((await audits()).length, 1);

    // 5. The Employees page offers the action to Admins only, for unverified ACTIVE members.
    const page = readFileSync("src/app/employees/page.tsx", "utf8");
    assert.match(page, /\/verify-email/);
    assert.match(page, /viewerRole === "ADMIN" && employee\.status === "ACTIVE" && employee\.emailVerified === false/);
    console.log("admin verify email passed: Admin only, own company only (404 across companies), not self, not PENDING or shared accounts, audited in the same transaction, codes revoked, rolled back with a failed audit, Employees list and button");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
