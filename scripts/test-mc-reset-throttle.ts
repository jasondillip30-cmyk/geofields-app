// Password reset send throttle (`sr:` keys, its own bucket since Sentinel B2-07; DROPPABLE-THROTTLE): at most
// 10 requests per client IP and 5 per address per hour reach the mailer; over the cap the answer is the same 202 and
// nothing is issued or mailed. Signup / verification sends (`s:`) used up for an address or IP do not block reset.
// Local disposable Postgres only.
import { settleAfterResponseForTests } from "../src/lib/after-response";
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";

import { POST as request } from "../src/app/api/auth/password-reset/request/route";
import { setAccountMailerForTests, type AccountMail } from "../src/lib/auth/accounts/mailer";
import { RESET_REQUEST_MESSAGE } from "../src/lib/auth/accounts/password-reset";
import { reserveSendAttempt, sendThrottleKeys } from "../src/lib/db/login-throttle";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  const mail: AccountMail[] = [];
  setAccountMailerForTests({ async send(m) { mail.push(m); } });
  const ask = async (email: string, ip: string) => {
    const res = await request(new Request("http://localhost/api/auth/password-reset/request", {
      method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify({ email })
    }));
    assert.equal(res.status, 202);
    assert.deepEqual(await res.json(), { message: RESET_REQUEST_MESSAGE });
    await settleAfterResponseForTests(); // the reset mail goes out after the response (Sentinel B2-03)
  };
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const mk = (email: string) => base.account.create({ data: { email, firstName: "T", surname: "T", passwordHash: "x", emailVerifiedAt: new Date() } });

    // Per IP: 10 different accounts from one address get mail, the 11th does not (same answer).
    for (let i = 0; i < 11; i++) await mk(`ip${i}@example.invalid`);
    for (let i = 0; i < 11; i++) await ask(`ip${i}@example.invalid`, "198.51.100.7");
    assert.equal(mail.length, 10);
    assert.ok(!mail.some((m) => m.to === "ip10@example.invalid"));

    // Per address: 5 requests from different IPs (the per-account 60 s gap is aged out between them), the 6th is held.
    const one = await mk("one@example.invalid");
    mail.length = 0;
    for (let i = 0; i < 6; i++) {
      await base.accountToken.updateMany({ where: { accountId: one.id }, data: { sentAt: new Date(Date.now() - 2 * 60 * 60 * 1000) } });
      await ask(one.email, `203.0.113.${i + 1}`);
    }
    assert.equal(mail.length, 5);

    // B2-07: the signup / verification bucket used up for an address and an IP; reset mail still goes out.
    const victim = await mk("victim@example.invalid");
    for (let i = 0; i < 12; i++) await reserveSendAttempt(sendThrottleKeys({ email: victim.email, ip: "198.51.100.200" }));
    assert.equal(await reserveSendAttempt(sendThrottleKeys({ email: victim.email, ip: "198.51.100.201" })), false, "s: bucket is full");
    mail.length = 0;
    await ask(victim.email, "198.51.100.200");
    assert.deepEqual(mail.map((m) => [m.kind, m.to]), [["password_reset", victim.email]], "reset has its own bucket");
    console.log("reset throttle test passed: sr: keys cap reset mail at 10 per IP and 5 per address per hour; same 202; signup spam cannot block reset");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
