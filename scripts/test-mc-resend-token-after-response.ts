// Frankie should-fix (launch-integrated, on 661a6f7): verify-email/resend must look up the account and issue the token
// after the response (runAfterResponse), the way password reset already does, so a known unverified address writes no
// token before the identical 202. Local disposable Postgres only (test-mc-*); nothing is sent.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";

import { holdAfterResponseForTests, settleAfterResponseForTests } from "../src/lib/after-response";
import { POST as resend } from "../src/app/api/auth/verify-email/resend/route";
import { setAccountMailerForTests } from "../src/lib/auth/accounts/mailer";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";

async function main() {
  process.exitCode = 1;
  assertMcTestDatabaseUrl();

  const base = new PrismaClient();
  holdAfterResponseForTests(true);
  try {
    const pw = "long enough password 1";
    const passwordHash = await hash(pw, 4);
    const unverified = "unverified-token-after@example.invalid";
    const verified = "verified-token-after@example.invalid";
    const nobody = "nobody-token-after@example.invalid";
    await base.account.create({ data: { email: unverified, firstName: "Un", surname: "Verified", passwordHash } });
    await base.account.create({ data: { email: verified, firstName: "Ver", surname: "Ified", passwordHash, emailVerifiedAt: new Date() } });

    setAccountMailerForTests({ async send() { /* instant; the hold is what defers the token write */ } });

    const count = (email: string) => base.accountToken.count({ where: { email, kind: "VERIFY_EMAIL" } });
    const before = { nobody: await count(nobody), unverified: await count(unverified), verified: await count(verified) };

    let ip = 0;
    const call = async (email: string) => {
      const res = await resend(new Request("http://localhost/api/auth/verify-email/resend", {
        method: "POST",
        headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${++ip % 250}` },
        body: JSON.stringify({ email })
      }));
      return { status: res.status, body: await res.text() };
    };

    const r = [] as Array<{ status: number; body: string }>;
    for (const email of [nobody, unverified, verified]) r.push(await call(email));
    assert.equal(r[0].status, 202);
    assert.deepEqual(r[1], r[0], "unverified is byte-identical to unknown");
    assert.deepEqual(r[2], r[0], "verified is byte-identical to unknown");

    assert.deepEqual(
      { nobody: await count(nobody), unverified: await count(unverified), verified: await count(verified) },
      before,
      "right after the response there is no new token row"
    );

    await settleAfterResponseForTests();
    assert.equal(await count(nobody), before.nobody, "unknown address: no token after settle");
    assert.equal(await count(verified), before.verified, "verified address: no token after settle");
    assert.equal(await count(unverified), before.unverified + 1, "unverified address: exactly one token after settle");

    const route = readFileSync("src/app/api/auth/verify-email/resend/route.ts", "utf8");
    assert.match(route, /runAfterResponse\(/);
    assert.doesNotMatch(route.split("runAfterResponse")[0], /readVerifier|resendEmailVerification|getAccountSummary|findAccountForLogin/, "lookup and issue are not started before runAfterResponse");
    assert.match(route, /runAfterResponse\([\s\S]*readVerifier[\s\S]*resendEmailVerification/);
    assert.doesNotMatch(route.split("runAfterResponse")[0], /await resendEmailVerification/, "the route does not await the issue before scheduling it");

    process.exitCode = 0;
    process.stdout.write("resend token after response: identical 202; no token row until settle; then exactly one for the unverified address and none for the others.\n");
  } finally {
    await settleAfterResponseForTests();
    holdAfterResponseForTests(false);
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => { process.stderr.write(String((error as Error)?.stack || error) + "\n"); process.exitCode = 1; });
