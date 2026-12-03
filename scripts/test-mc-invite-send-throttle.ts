// Invite send caps (Sentinel B2-04; DROPPABLE-THROTTLE): 20 invites per inviting member per hour and 100 per
// company per day, shared by POST /api/invites and POST /api/employees; over a cap a 429 and nothing is created or
// mailed. Another company is unaffected. Local disposable Postgres only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";

import { POST as createEmployee } from "../src/app/api/employees/route";
import { POST as invite } from "../src/app/api/invites/route";
import { setAccountMailerForTests, type AccountMail } from "../src/lib/auth/accounts/mailer";
import { INVITE_SEND_THROTTLED_MESSAGE, inviteSendThrottleKeys, purgeExpiredLoginThrottle } from "../src/lib/db/login-throttle";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { testSessionToken } from "./lib/mc-session";

const A = "cmp_geofields";
const B = "cmp_mc_send_b";

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const base = new PrismaClient();
  const mail: AccountMail[] = [];
  setAccountMailerForTests({ async send(m) { mail.push(m); } });
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    await base.$executeRawUnsafe(`INSERT INTO "Company" (id, name, code, status, "blobPrefix", "updatedAt") VALUES ($1, 'MC Send B', 'mc-send-b', 'ACTIVE', 'c/' || $1 || '/', now())`, B);
    const mk = async (companyId: string, key: string, role: "ADMIN" | "MANAGER") => {
      const account = await base.account.create({ data: { email: `${key}@example.invalid`, firstName: "S", surname: key, passwordHash: "x", emailVerifiedAt: new Date() } });
      const m = await base.user.create({ data: { companyId, email: `${key}@example.invalid`, fullName: `S ${key}`, passwordHash: "account-login-only", role, accountId: account.id } });
      return testSessionToken(m.id);
    };
    const admins = await Promise.all(Array.from({ length: 6 }, (_, i) => mk(A, `admin${i}`, "ADMIN")));
    const manager = await mk(A, "manager", "MANAGER");
    const adminB = await mk(B, "adminb", "ADMIN");
    mail.length = 0;
    let n = 0;
    const send = async (token: string, via: "invites" | "employees" = "invites") => {
      const route = via === "invites" ? invite : createEmployee;
      const res = await route(new NextRequest(`http://localhost/api/${via}`, {
        method: "POST", headers: { cookie: "gf_session=" + token, "content-type": "application/json" },
        body: JSON.stringify({ email: `to${++n}@example.invalid`, role: "FIELD" })
      }));
      return { status: res.status, body: (await res.json()) as { message?: string } };
    };

    // Per member: 20 an hour (both routes share it), then 429; nothing created or mailed for the refused one.
    for (let i = 0; i < 20; i++) assert.equal((await send(manager, i % 2 ? "employees" : "invites")).status, 202, `manager invite ${i + 1}`);
    const before = await base.userInvite.count();
    const capped = await send(manager);
    assert.equal(capped.status, 429);
    assert.equal(capped.body.message, INVITE_SEND_THROTTLED_MESSAGE);
    assert.equal((await send(manager, "employees")).status, 429, "employees POST shares the cap");
    assert.equal(await base.userInvite.count(), before, "no invite row over the cap");
    assert.equal(mail.length, 20, "no mail over the cap");

    // Per company: 100 a day across members. 20 used; four Admins add 80; the next one (any member) is refused.
    for (let a = 0; a < 4; a++) for (let i = 0; i < 20; i++) assert.equal((await send(admins[a])).status, 202);
    assert.equal(await base.userInvite.count({ where: { companyId: A } }), 100);
    assert.equal((await send(admins[4])).status, 429, "company cap reached for a fresh member");
    assert.equal((await send(admins[5], "employees")).status, 429);
    assert.equal(await base.userInvite.count({ where: { companyId: A } }), 100);
    // Another company is unaffected.
    assert.equal((await send(adminB)).status, 202, "company B still sends");

    // Sentinel B2-04 gap: ia: (1h) and ic: (1d) rows must survive the 15-minute login purge. Someone who stays just
    // under the cap must not get their count reset; after the window the rows are purged.
    const C = "cmp_mc_send_c";
    await base.$executeRawUnsafe(`INSERT INTO "Company" (id, name, code, status, "blobPrefix", "updatedAt") VALUES ($1, 'MC Send C', 'mc-send-c', 'ACTIVE', 'c/' || $1 || '/', now())`, C);
    const accountC = await base.account.create({ data: { email: "adminc@example.invalid", firstName: "S", surname: "adminc", passwordHash: "x", emailVerifiedAt: new Date() } });
    const memberC = await base.user.create({ data: { companyId: C, email: "adminc@example.invalid", fullName: "S adminc", passwordHash: "account-login-only", role: "ADMIN", accountId: accountC.id } });
    const tC = await testSessionToken(memberC.id);
    const sendKeys = inviteSendThrottleKeys({ companyId: C, actorId: memberC.id });
    for (let i = 0; i < 19; i++) assert.equal((await send(tC)).status, 202, `just-under-cap ${i + 1}`);
    const ago = (ms: number) => new Date(Date.now() - ms);
    await base.loginThrottle.update({ where: { keyHash: sendKeys.actor }, data: { updatedAt: ago(30 * 60_000), lockedUntil: null } });
    await base.loginThrottle.update({ where: { keyHash: sendKeys.company }, data: { updatedAt: ago(12 * 60 * 60_000), lockedUntil: null } });
    await purgeExpiredLoginThrottle();
    const keptActor = await base.loginThrottle.findUnique({ where: { keyHash: sendKeys.actor } });
    const keptCompany = await base.loginThrottle.findUnique({ where: { keyHash: sendKeys.company } });
    assert.equal(keptActor?.failures, 19, "ia: just under cap, 30 min idle: kept (1h window)");
    assert.equal(keptCompany?.failures, 19, "ic: just under cap, 12 h idle: kept (1d window)");
    assert.equal((await send(tC)).status, 202, "20th still counts toward the kept cap");
    assert.equal((await send(tC)).status, 429, "21st still refused: the count was not reset");
    await base.loginThrottle.update({ where: { keyHash: sendKeys.actor }, data: { updatedAt: ago(61 * 60_000), lockedUntil: null } });
    await purgeExpiredLoginThrottle();
    assert.equal(await base.loginThrottle.findUnique({ where: { keyHash: sendKeys.actor } }), null, "ia: 61 min idle: purged");
    await base.loginThrottle.update({ where: { keyHash: sendKeys.company }, data: { updatedAt: ago(25 * 60 * 60_000), lockedUntil: null } });
    await purgeExpiredLoginThrottle();
    assert.equal(await base.loginThrottle.findUnique({ where: { keyHash: sendKeys.company } }), null, "ic: 25 h idle: purged");

    console.log("invite send throttle test passed: 20 per member per hour and 100 per company per day across /api/invites and /api/employees; 429 sends nothing; other company unaffected; ia:/ic: rows survive the 15-minute purge for their 1h/1d windows");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
