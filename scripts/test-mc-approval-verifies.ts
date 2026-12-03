// Wave 1 (staff-batch-plan section 9, Resend deferred; Frankie's decision): an ADMIN approving a join-link signup (PENDING -> ACTIVE) also marks the
// person's email verified, in the same transaction, scoped to the approving Admin's company, with an audit row (actor, target
// account, company, action), and revokes live VERIFY_EMAIL rows. The join link alone NEVER verifies. An Admin of company A
// cannot approve (404), so cannot verify, a membership in company B. A Manager's approval does not verify. Local disposable Postgres only.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";

import { POST as approve } from "../src/app/api/members/[membershipId]/approve/route";
import { acceptJoinLink } from "../src/lib/auth/accounts/joining";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const B = "cmp_mc_approval_b";
const sha = (v: string) => createHash("sha256").update(v).digest("hex");

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    await fx.company(B, "MC Approval B");
    const adminA = await fx.member(COMPANY_A, "appr-admin-a", "ADMIN");
    const managerA = await fx.member(COMPANY_A, "appr-manager-a", "MANAGER");
    const adminB = await fx.member(B, "appr-admin-b", "ADMIN");
    const [tAdminA, tManagerA, tAdminB] = await Promise.all([fx.token(adminA.id), fx.token(managerA.id), fx.token(adminB.id)]);
    const future = new Date(Date.now() + 86_400_000);
    const mkLink = async (companyId: string, createdById: string) => {
      const token = randomBytes(32).toString("base64url");
      await base.joinLink.create({ data: { companyId, tokenHash: sha(token), role: "FIELD", requiresApproval: true, expiresAt: future, createdById } });
      return token;
    };
    const linkA = await mkLink(COMPANY_A, adminA.id);
    const linkB = await mkLink(B, adminB.id);
    const doApprove = (token: string, membershipId: string, body: unknown = {}) => fx.json(approve(fx.req(`/api/members/${membershipId}/approve`, token, "POST", body), fx.params({ membershipId })));
    // An unverified signup (as the join-link signup makes it) with a live verification code, who then uses the link.
    const signupAndJoin = async (key: string, link: string, companyId: string) => {
      const account = await fx.account(`${key}@example.invalid`, false);
      await base.accountToken.create({ data: { kind: "VERIFY_EMAIL", accountId: account.id, email: account.email, linkTokenHash: sha(`${key}-link`), codeHash: "x", expiresAt: future } });
      const joined = await acceptJoinLink(account.id, link);
      assert.equal(joined.ok && joined.state, "pending", "an unverified account lands PENDING");
      const membership = await base.user.findFirstOrThrow({ where: { companyId, accountId: account.id } });
      const verifiedAt = async () => (await base.account.findUniqueOrThrow({ where: { id: account.id } })).emailVerifiedAt;
      const liveCodes = () => base.accountToken.count({ where: { accountId: account.id, kind: "VERIFY_EMAIL", usedAt: null, revokedAt: null } });
      assert.equal(await verifiedAt(), null, "the join link alone never verifies");
      assert.equal(await liveCodes(), 1);
      return { account, membership, verifiedAt, liveCodes };
    };
    const verifyAudits = (companyId: string) => base.auditLog.findMany({ where: { companyId, action: "email_verified_by_approval" } });

    // 1. Cross-company denial: an Admin of B cannot approve, so cannot verify, a membership in A (404); nothing changes.
    const p1 = await signupAndJoin("appr-p1", linkA, COMPANY_A);
    const denied = await doApprove(tAdminB, p1.membership.id);
    assert.equal(denied.status, 404);
    assert.equal(await p1.verifiedAt(), null, "denied: still unverified");
    assert.equal(await p1.liveCodes(), 1, "denied: the code is not revoked");
    assert.equal((await base.user.findUniqueOrThrow({ where: { id: p1.membership.id } })).status, "PENDING");
    assert.equal((await verifyAudits(COMPANY_A)).length + (await verifyAudits(B)).length, 0);
    // The helper itself is a second wall: asked for company A's membership while running as company B it finds nothing.
    const { verifyAccountOfApprovedMembership } = await import("../src/lib/auth/accounts/approval-verification");
    const { runAsCompany } = await import("../src/lib/db/company-context");
    const { prisma } = await import("../src/lib/prisma");
    const wall = await runAsCompany(B, () => prisma.$transaction((tx) => verifyAccountOfApprovedMembership(tx, p1.membership.id)));
    assert.equal(wall, null, "company B's context cannot reach company A's membership");
    assert.equal(await p1.verifiedAt(), null);

    // 2. A refused approval verifies nothing (a Manager may not approve MANAGER, rule 2) ...
    assert.equal((await doApprove(tManagerA, p1.membership.id, { role: "MANAGER" })).status, 403);
    assert.equal(await p1.verifiedAt(), null);
    // ... and a MANAGER's own approval does not verify (an Admin vouches for the address).
    const approvedByManager = await doApprove(tManagerA, p1.membership.id, { role: "FIELD" });
    assert.equal(approvedByManager.status, 200);
    assert.equal((await base.user.findUniqueOrThrow({ where: { id: p1.membership.id } })).status, "ACTIVE");
    assert.equal(await p1.verifiedAt(), null, "a Manager's approval does not verify the email");
    assert.equal(await p1.liveCodes(), 1);
    assert.equal((await verifyAudits(COMPANY_A)).length, 0);

    // 3. The Admin of the same company: ACTIVE and verified, the code revoked, one audit row (actor, target account, company, action).
    const p3 = await signupAndJoin("appr-p3", linkA, COMPANY_A);
    const ok = await doApprove(tAdminA, p3.membership.id, { role: "FIELD" });
    assert.equal(ok.status, 200);
    assert.equal((await base.user.findUniqueOrThrow({ where: { id: p3.membership.id } })).status, "ACTIVE");
    assert.ok(await p3.verifiedAt(), "the Admin's approval verified the email");
    assert.equal(await p3.liveCodes(), 0, "live VERIFY_EMAIL rows are revoked");
    const audits = await verifyAudits(COMPANY_A);
    assert.equal(audits.length, 1);
    const row = audits[0];
    assert.deepEqual([row.companyId, row.action, row.entityId, row.actorId, row.actorRole], [COMPANY_A, "email_verified_by_approval", p3.membership.id, adminA.id, "ADMIN"]);
    const after = JSON.parse(row.afterValueJson ?? "{}");
    assert.deepEqual([after.accountId, after.companyId, after.membershipId, after.revokedVerificationRows], [p3.account.id, COMPANY_A, p3.membership.id, 1]);
    assert.ok(await base.auditLog.findFirst({ where: { companyId: COMPANY_A, action: "membership_approved", entityId: p3.membership.id } }), "the approval itself is audited as before");
    assert.equal((await verifyAudits(B)).length, 0);
    // The same person can sign in elsewhere as verified: a second approval attempt is a 409 and writes nothing more.
    assert.equal((await doApprove(tAdminA, p3.membership.id)).status, 409);
    assert.equal((await verifyAudits(COMPANY_A)).length, 1);

    // 4. The same unverified person waits in A and in B: A's Admin approving A's membership verifies the account (one person, one
    //    email), but B's membership stays PENDING and B's rows are untouched.
    const p4 = await signupAndJoin("appr-p4", linkA, COMPANY_A);
    const joinedB = await acceptJoinLink(p4.account.id, linkB);
    assert.equal(joinedB.ok && joinedB.state, "pending");
    const inB = await base.user.findFirstOrThrow({ where: { companyId: B, accountId: p4.account.id } });
    assert.equal((await doApprove(tAdminA, p4.membership.id)).status, 200);
    assert.ok(await p4.verifiedAt());
    assert.equal((await base.user.findUniqueOrThrow({ where: { id: inB.id } })).status, "PENDING", "B's membership is still B's Admin's decision");
    assert.equal((await verifyAudits(B)).length, 0, "nothing written in company B");
    assert.equal((await doApprove(tAdminA, inB.id)).status, 404, "and A's Admin still cannot approve it");

    // 5. Already verified: approval works as before and writes no verification row.
    const verified = await fx.account("appr-already@example.invalid", true);
    const joined5 = await acceptJoinLink(verified.id, linkA);
    assert.equal(joined5.ok && joined5.state, "pending");
    const m5 = await base.user.findFirstOrThrow({ where: { companyId: COMPANY_A, accountId: verified.id } });
    const before = (await verifyAudits(COMPANY_A)).length;
    assert.equal((await doApprove(tAdminA, m5.id)).status, 200);
    assert.equal((await verifyAudits(COMPANY_A)).length, before, "no verification row for an already verified email");

    console.log("approval verifies passed: an Admin's approval marks the email verified in the same transaction (code revoked, audit row with actor/account/company/action); a join link alone, a Manager's approval and a refused approval never verify; company B's Admin cannot approve or verify company A's membership");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
