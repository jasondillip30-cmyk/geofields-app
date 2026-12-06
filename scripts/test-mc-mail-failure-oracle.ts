// Sentinel M1 (launch-integrated, fdd109a): when mail cannot be sent (provider down, or production mail not configured), the two
// unauthenticated send paths must not reveal whether an address has an account.
//  - POST /api/auth/verify-email/resend: an existing UNVERIFIED address used to get 500 (the send threw) while an unknown or verified
//    address got 202.
//  - POST /api/auth/signup (join branch): a new address got 500 while an unverified one inside the 60 s gap got 202.
// Now both swallow a mail error (logging the template and error class only) and answer the identical 202 with the identical body.
// Local disposable Postgres only (test-mc-*); nothing is sent.
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";

import { settleAfterResponseForTests } from "../src/lib/after-response";
import { POST as signup } from "../src/app/api/auth/signup/route";
import { POST as resend } from "../src/app/api/auth/verify-email/resend/route";
import { setAccountMailerForTests, unconfiguredResendMailer, type AccountMail, type AccountMailer } from "../src/lib/auth/accounts/mailer";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { signupToken } from "./lib/signup-token-fixture";

const SECRET = "PROVIDER_SECRET_detail_9f3a";
const logs: string[] = [];
for (const level of ["log", "info", "warn", "error", "debug"] as const) {
  console[level] = (...args: unknown[]) => { logs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")); };
}

async function main() {
  process.exitCode = 1; // cleared only by the last line
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    const tok = await signupToken(base);
    const pw = "long enough password 1";
    const passwordHash = await hash(pw, 4);
    const unverified = "unverified@example.invalid";
    const verified = "verified@example.invalid";
    const nobody = "nobody@example.invalid";
    await base.account.create({ data: { email: unverified, firstName: "Un", surname: "Verified", passwordHash } });
    await base.account.create({ data: { email: verified, firstName: "Ver", surname: "Ified", passwordHash, emailVerifiedAt: new Date() } });

    let ip = 0;
    const post = async (handler: (r: Request) => Promise<Response>, path: string, body: unknown, email: string) => {
      const res = await handler(new Request("http://localhost" + path, {
        method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${++ip % 250}` }, body: JSON.stringify(body)
      }));
      // Byte-for-byte: status + raw body text with this address masked (the signup body echoes it in `next`).
      return { status: res.status, body: (await res.text()).split(encodeURIComponent(email)).join("<E>").split(email).join("<E>") };
    };

    const throwing: AccountMailer = { async send(m: AccountMail) { throw new Error(`${SECRET} for ${m.to}`); } };
    for (const [label, mailer] of [["provider throws", throwing], ["production mail unconfigured", unconfiguredResendMailer]] as const) {
      setAccountMailerForTests(mailer);
      logs.length = 0;

      // verify-email/resend: unknown, unverified (real work: a fresh token row), verified.
      const tokensBefore = await base.accountToken.count({ where: { email: unverified, kind: "VERIFY_EMAIL" } });
      const r = [] as Array<{ status: number; body: string }>;
      for (const email of [nobody, unverified, verified]) r.push(await post(resend, "/api/auth/verify-email/resend", { email }, email));
      assert.equal(r[0].status, 202, `${label}: resend answers 202`);
      assert.deepEqual(r[1], r[0], `${label}: resend, unverified is byte-identical to unknown`);
      assert.deepEqual(r[2], r[0], `${label}: resend, verified is byte-identical to unknown`);
      await settleAfterResponseForTests();
      const tokensAfter = await base.accountToken.count({ where: { email: unverified, kind: "VERIFY_EMAIL" } });
      assert.ok(tokensAfter > tokensBefore || label !== "provider throws", `${label}: the unverified address still did its work (new token row after settle), not short-circuited`);
      // Let the 60 s gap pass for the next round.
      await base.accountToken.updateMany({ where: { email: unverified }, data: { sentAt: new Date(Date.now() - 3_600_000 - 1000), revokedAt: new Date() } });

      // signup (join branch): new address, existing unverified, verified, and the same new address again inside the 60 s gap.
      const fresh = `fresh-${label.replace(/\W/g, "")}@example.invalid`;
      const s = [] as Array<{ status: number; body: string }>;
      for (const email of [fresh, unverified, verified, fresh]) s.push(await post(signup, "/api/auth/signup", { firstName: "Si", surname: "Gn", email, password: pw, ...tok }, email));
      assert.equal(s[0].status, 202, `${label}: signup answers 202 for a new address`);
      for (let i = 1; i < s.length; i++) assert.deepEqual(s[i], s[0], `${label}: signup case ${i} is byte-identical to a new address`);
      assert.ok(await base.account.findUnique({ where: { email: fresh } }), `${label}: the new account was still created`);

      // Logs: template and error class only. Never the provider detail, an address, a code or a link.
      const joined = logs.join("\n");
      assert.ok(!joined.includes(SECRET), `${label}: provider detail not logged`);
      assert.ok(!/@example\.invalid/.test(joined), `${label}: no address in the mail-failure logs`);
      assert.ok(!/token=|\/verify-email\/link|\b\d{6}\b/.test(joined), `${label}: no link or code in logs`);
      assert.ok(/verify_email/.test(joined) && /signup_existing/.test(joined), `${label}: template names are logged`);
    }
    setAccountMailerForTests(null);
    process.exitCode = 0;
    process.stdout.write("mail failure oracle closed: resend and signup answer one identical 202 (status and body) for unknown, unverified and verified addresses when mail throws or is unconfigured; work still done; logs carry template and class only.\n");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => { process.stderr.write(String((error as Error)?.stack || error) + "\n"); process.exitCode = 1; });
