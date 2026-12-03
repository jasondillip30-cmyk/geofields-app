// Sentinel B2-05: a re-invite revokes only the open invites whose role the actor may grant. A Manager's FIELD
// re-invite keeps an Admin's live MANAGER invite for the same address (same 202, nothing sent); an Admin replaces any.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";

import { POST as invite } from "../src/app/api/invites/route";
import { setAccountMailerForTests } from "../src/lib/auth/accounts/mailer";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const base = new PrismaClient();
  setAccountMailerForTests({ async send() {} });
  const fx = memberFixtures(base);
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const admin = await fx.member(COMPANY_A, "admin", "ADMIN");
    const manager = await fx.member(COMPANY_A, "manager", "MANAGER");
    const send = async (actorId: string, role: string) => (await fx.json(invite(fx.req("/api/invites", await fx.token(actorId), "POST", { email: "target@example.invalid", role })))).status;
    const open = () => base.userInvite.findMany({ where: { email: "target@example.invalid", acceptedAt: null, revokedAt: null }, select: { id: true, role: true } });

    await fx.token(admin.id);
    await fx.token(manager.id);
    let sent = 0;
    setAccountMailerForTests({ async send(mail) { if (mail.kind === "invite") sent += 1; } });
    assert.equal(await send(admin.id, "MANAGER"), 202);
    const first = await open();
    assert.equal(await send(manager.id, "FIELD"), 202, "same answer either way");
    assert.deepEqual(await open(), first, "Manager's re-invite left the Admin's live MANAGER invite open");
    assert.equal(sent, 1, "nothing sent for the kept invite");
    await base.userInvite.updateMany({ where: { email: "target@example.invalid" }, data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal(await send(manager.id, "FIELD"), 202);
    assert.deepEqual((await open()).map((r) => r.role), ["FIELD"], "an expired invite above the actor's reach is replaced");
    assert.equal(await send(manager.id, "OFFICE"), 202);
    assert.deepEqual((await open()).map((r) => r.role), ["OFFICE"], "a Manager replaces an invite it could grant");
    assert.equal(await send(admin.id, "ADMIN"), 202);
    assert.deepEqual((await open()).map((r) => r.role), ["ADMIN"]);
    assert.equal(await send(admin.id, "FIELD"), 202);
    assert.deepEqual((await open()).map((r) => r.role), ["FIELD"], "an Admin's re-invite replaces any open invite");
    assert.equal(sent, 5);
    console.log("re-invite scope passed: a re-invite revokes only invites whose role the actor may grant");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
