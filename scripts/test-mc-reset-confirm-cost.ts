// Sentinel B2-08: password reset confirm looks the link up before the bcrypt work, so made-up, used or expired
// tokens cost an indexed read, not a password hash. Measured against one real hash in the same process (a large
// margin, so a slow box does not flake it). Local disposable Postgres only, synthetic data.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";

import { hashAccountPassword } from "../src/lib/auth/accounts/passwords";
import { confirmPasswordReset } from "../src/lib/auth/accounts/password-reset";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";

const PASSWORD = "Correct-horse-battery-9";

async function timed(fn: () => Promise<unknown>) {
  const start = process.hrtime.bigint();
  await fn();
  return Number(process.hrtime.bigint() - start) / 1e6;
}

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const account = await base.account.create({ data: { email: "cost@example.invalid", firstName: "C", surname: "C", passwordHash: "x", emailVerifiedAt: new Date() } });
    const expired = randomBytes(32).toString("base64url");
    const used = randomBytes(32).toString("base64url");
    const sha = (t: string) => createHash("sha256").update(t).digest("hex");
    await base.accountToken.create({ data: { kind: "PASSWORD_RESET", accountId: account.id, email: account.email, linkTokenHash: sha(expired), sentAt: new Date(), expiresAt: new Date(Date.now() - 1000) } });
    await base.accountToken.create({ data: { kind: "PASSWORD_RESET", accountId: account.id, email: account.email, linkTokenHash: sha(used), sentAt: new Date(), expiresAt: new Date(Date.now() + 60_000), usedAt: new Date() } });

    await hashAccountPassword(PASSWORD); // warm up
    const hashMs = Math.min(await timed(() => hashAccountPassword(PASSWORD)), await timed(() => hashAccountPassword(PASSWORD)));
    for (const token of [randomBytes(32).toString("base64url"), expired, used]) {
      await confirmPasswordReset(token, PASSWORD); // warm the query path
      const runs = [];
      for (let i = 0; i < 5; i++) runs.push(await timed(async () => assert.deepEqual(await confirmPasswordReset(token, PASSWORD), { ok: false })));
      const median = runs.sort((a, b) => a - b)[2];
      assert.ok(median < hashMs / 3, `a dead token answered in ${median.toFixed(1)} ms, one hash takes ${hashMs.toFixed(1)} ms`);
    }
    assert.equal((await base.account.findUniqueOrThrow({ where: { id: account.id } })).passwordHash, "x", "nothing changed");
    console.log(`reset confirm cost passed: unknown / expired / used tokens answer without a bcrypt hash (hash ${hashMs.toFixed(0)} ms)`);
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
