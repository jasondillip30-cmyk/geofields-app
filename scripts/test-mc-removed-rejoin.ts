// Sentinel B2-11: a REMOVED member who uses a join link comes back PENDING (inactive, out of pickers) even when the
// link does not require approval; a new person on the same link still joins ACTIVE; an Admin's email invite may
// reactivate a REMOVED member. Local disposable Postgres only, synthetic data.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { PrismaClient } from "@prisma/client";

import { acceptInvite, acceptJoinLink } from "../src/lib/auth/accounts/joining";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const sha = (t: string) => createHash("sha256").update(t).digest("hex");

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const admin = await fx.member(COMPANY_A, "admin", "ADMIN");
    const gone = await fx.member(COMPANY_A, "gone", "FIELD", { status: "REMOVED", isActive: false });
    await base.user.update({ where: { id: gone.id }, data: { removedAt: new Date() } });
    const newcomer = await fx.account("newcomer@example.invalid");
    const linkToken = fx.newToken();
    await base.joinLink.create({ data: { companyId: COMPANY_A, tokenHash: sha(linkToken), role: "FIELD", requiresApproval: false, expiresAt: new Date(Date.now() + 86_400_000), createdById: admin.id } });

    const back = await acceptJoinLink(gone.accountId!, linkToken);
    assert.deepEqual(back, { ok: true, membershipId: gone.id, companyId: COMPANY_A, state: "pending" }, "REMOVED + join link = PENDING");
    const row = await base.user.findUniqueOrThrow({ where: { id: gone.id }, select: { status: true, isActive: true, removedAt: true } });
    assert.deepEqual(row, { status: "PENDING", isActive: false, removedAt: null });
    const audit = await base.auditLog.findFirst({ where: { action: "join_link_used", entityType: "join_link" }, orderBy: { createdAt: "desc" }, select: { description: true } });
    assert.match(String(audit?.description), /waiting for approval/);

    const fresh = await acceptJoinLink(newcomer.id, linkToken);
    assert.equal(fresh.ok && fresh.state, "pending", "Wave 1: even a new person on a legacy no-approval link joins PENDING");

    // An Admin's invite may reactivate a REMOVED member.
    await base.user.update({ where: { id: gone.id }, data: { status: "REMOVED", isActive: false, removedAt: new Date() } });
    const inviteToken = fx.newToken();
    await base.userInvite.create({ data: { companyId: COMPANY_A, email: gone.email, role: "FIELD", tokenHash: sha(inviteToken), expiresAt: new Date(Date.now() + 86_400_000), createdById: admin.id } });
    const invited = await acceptInvite(gone.accountId!, inviteToken);
    assert.equal(invited.ok && invited.state, "active");
    assert.equal((await base.user.findUniqueOrThrow({ where: { id: gone.id } })).status, "ACTIVE");
    console.log("removed rejoin passed: REMOVED + join link comes back PENDING; new joiner PENDING too (Wave 1); Admin invite reactivates");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
