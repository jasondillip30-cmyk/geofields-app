// Block 3 item 2 (Sentinel B2-12): removing or deleting a member who created invites or join links used to answer
// 500 (the hard delete hit UserInvite/JoinLink.createdById ON DELETE RESTRICT, P2003). Now DELETE and remove keep
// the row, so the FK never fires, and the member's open invites and join links are revoked in the same
// transaction (audited); leave does the same. Accepted invites are left alone. employeeAccessFailure turns any
// remaining P2003 into a 409. Local disposable Postgres only, synthetic data; email stays stubbed.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Prisma, PrismaClient } from "@prisma/client";

import { DELETE as deleteEmployee } from "../src/app/api/employees/[employeeId]/route";
import { POST as invite } from "../src/app/api/invites/route";
import { GET as listLinks, POST as createLink } from "../src/app/api/join-links/route";
import { POST as leave } from "../src/app/api/members/leave/route";
import { POST as remove } from "../src/app/api/members/[membershipId]/remove/route";
import { acceptInvite, acceptJoinLink } from "../src/lib/auth/accounts/joining";
import { setAccountMailerForTests } from "../src/lib/auth/accounts/mailer";
import { employeeAccessFailure } from "../src/lib/employee-reviewer-access";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  const links = new Map<string, string>();
  setAccountMailerForTests({ async send(mail) { if (mail.kind === "invite") links.set(mail.to, mail.linkPath.split("#token=")[1]); } });
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const admin = await fx.member(COMPANY_A, "admin", "ADMIN");
    const admin2 = await fx.member(COMPANY_A, "admin2", "ADMIN");
    const manager = await fx.member(COMPANY_A, "manager", "MANAGER");
    const manager2 = await fx.member(COMPANY_A, "manager2", "MANAGER");
    const joiner = await fx.account("joiner@example.invalid");
    const accepted = await fx.account("accepted@example.invalid");
    const sendInvite = async (actor: string, email: string) =>
      (await fx.json(invite(fx.req("/api/invites", await fx.token(actor), "POST", { email, role: "FIELD" })))).status;

    // The Manager invites two people; one accepts before the Manager is removed.
    assert.equal(await sendInvite(manager.id, "open@example.invalid"), 202);
    assert.equal(await sendInvite(manager.id, accepted.email), 202);
    assert.equal((await acceptInvite(accepted.id, links.get(accepted.email))).ok, true);

    // Hard delete of a creator row is still refused by the FK (kept as Restrict): the API must not try it.
    await assert.rejects(base.user.delete({ where: { id: manager.id } }), (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2003");

    const del = await deleteEmployee(fx.req(`/api/employees/${manager.id}`, await fx.token(admin.id), "DELETE"), fx.params({ employeeId: manager.id }));
    assert.equal(del.status, 200, "no 500 for a member who created invites: " + (await del.clone().text()));
    const invites = await base.userInvite.findMany({ where: { createdById: manager.id }, select: { email: true, acceptedAt: true, revokedAt: true } });
    assert.ok(invites.find((i) => i.email === "open@example.invalid")?.revokedAt, "open invite revoked");
    const done = invites.find((i) => i.email === accepted.email);
    assert.ok(done?.acceptedAt && !done.revokedAt, "accepted invite left alone");
    assert.equal((await acceptInvite((await fx.account("open@example.invalid")).id, links.get("open@example.invalid"))).ok, false);
    const audit = await base.auditLog.findFirst({ where: { entityId: manager.id, action: "creator_links_revoked" }, select: { afterValueJson: true } });
    assert.deepEqual(JSON.parse(audit?.afterValueJson ?? "null"), { invites: 1, joinLinks: 0 });

    // A second Admin creates a join link, then is removed through the remove route: the link is revoked.
    const made = await fx.json(createLink(fx.req("/api/join-links", await fx.token(admin2.id), "POST", { role: "FIELD", requiresApproval: false })));
    assert.equal(made.status, 201);
    const linkToken = String(made.body!.data.path).replace("/join#token=", "");
    assert.equal((await fx.json(remove(fx.req(`/api/members/${admin2.id}/remove`, await fx.token(admin.id), "POST", {}), fx.params({ membershipId: admin2.id })))).status, 200);
    const listed = await fx.json(listLinks(fx.req("/api/join-links", await fx.token(admin.id))));
    assert.ok(listed.body!.data.every((l: { revokedAt: string | null }) => l.revokedAt), "the removed Admin's link shows as revoked");
    assert.equal((await acceptJoinLink(joiner.id, linkToken)).ok, false);

    // Leaving revokes the leaver's own open invites too.
    assert.equal(await sendInvite(manager2.id, "later@example.invalid"), 202);
    assert.equal((await fx.json(leave(fx.req("/api/members/leave", await fx.token(manager2.id), "POST", {})))).status, 200);
    assert.ok((await base.userInvite.findFirstOrThrow({ where: { email: "later@example.invalid" } })).revokedAt);

    // Safety net: a P2003 that still reaches employeeAccessFailure is a 409, not a 500.
    const fk = new Prisma.PrismaClientKnownRequestError("fk", { code: "P2003", clientVersion: Prisma.prismaVersion.client });
    assert.equal(employeeAccessFailure(fk).status, 409);
    console.log("remove invite creator passed: DELETE/remove/leave of an invite or link creator answers 200, revokes their open invites and links (audited), keeps accepted ones; P2003 -> 409");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
