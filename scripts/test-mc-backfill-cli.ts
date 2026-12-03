// Wave 1 (Sentinel M1 part 1): scripts/backfill-accounts.ts needs --allow-production for a production target and keeps the host
// guard; --preflight is read-only and exits non-zero on duplicate emails (case-insensitive), missing emails and one-word names.
// The guard is tested as a pure function with fake environments (nothing here connects to any real database); the modes run on the
// local disposable Postgres with synthetic data.
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";

import { assertBackfillTarget, parseBackfillArgs, runBackfillCli } from "./lib/backfill-cli";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";

const A = "cmp_geofields";
const FAKE_PROD = "ep-fake-prod-00000000.c-5.us-east-1.aws.neon.tech";
const FAKE_OTHER = "ep-fake-other-11111111.c-5.us-east-1.aws.neon.tech";
const url = (host: string) => `postgresql://u:p@${host}/db`;

function guardTests() {
  const none = parseBackfillArgs([]);
  const allow = parseBackfillArgs(["--allow-production"]);
  assert.deepEqual(none, { preflight: false, allowProduction: false, verifyActiveStaff: false });
  assert.deepEqual(parseBackfillArgs(["--preflight", "--allow-production"]), { preflight: true, allowProduction: true, verifyActiveStaff: false });
  assert.throws(() => parseBackfillArgs(["--allow-prod"]), /Unknown option/);
  assert.throws(() => parseBackfillArgs(["--force"]), /Unknown option/);

  // Without the flag: the old rules.
  assert.doesNotThrow(() => assertBackfillTarget({ DATABASE_URL: "postgresql://u:p@127.0.0.1:55720/geofields_mc_x" }, none));
  assert.throws(() => assertBackfillTarget({ DATABASE_URL: "postgresql://u:p@127.0.0.1/x", NODE_ENV: "production" }, none), /production environment/);
  assert.throws(() => assertBackfillTarget({ DATABASE_URL: "postgresql://u:p@127.0.0.1/x", VERCEL_ENV: "production" }, none), /--allow-production/);
  assert.throws(() => assertBackfillTarget({ DATABASE_URL: url(FAKE_PROD), GEOFIELDS_PROD_DB_HOSTS: FAKE_PROD }, none), /production database host/);
  assert.throws(() => assertBackfillTarget({ DATABASE_URL: url(FAKE_PROD) }, none), /GEOFIELDS_PROD_DB_HOSTS is not set/);
  assert.throws(() => assertBackfillTarget({}, none), /DATABASE_URL is not set/);

  // With the flag: the production environment and the listed production host are allowed; nothing else is.
  const ok = assertBackfillTarget({ DATABASE_URL: url(FAKE_PROD), GEOFIELDS_PROD_DB_HOSTS: FAKE_PROD, VERCEL_ENV: "production" }, allow);
  assert.equal(ok.local, false);
  assert.ok(!JSON.stringify(ok).includes(FAKE_PROD), "the full host is never in the output (masked and fingerprinted)");
  assert.match(ok.fingerprint, /^[0-9a-f]{12}$/);
  assert.throws(() => assertBackfillTarget({ DATABASE_URL: url(FAKE_PROD) }, allow), /GEOFIELDS_PROD_DB_HOSTS is not set/, "the guard stays closed when the list is missing");
  assert.throws(() => assertBackfillTarget({ DATABASE_URL: url(FAKE_OTHER), GEOFIELDS_PROD_DB_HOSTS: FAKE_PROD }, allow), /not listed in GEOFIELDS_PROD_DB_HOSTS/, "an unlisted remote host is refused even with the flag");
  assert.throws(() => assertBackfillTarget({ DATABASE_URL: url(FAKE_PROD), DATABASE_URL_UNPOOLED: url(FAKE_OTHER), GEOFIELDS_PROD_DB_HOSTS: FAKE_PROD }, allow), /not listed/, "every database variable must be the listed host");
  assert.doesNotThrow(() => assertBackfillTarget({ DATABASE_URL: "postgresql://u:p@127.0.0.1/x", NODE_ENV: "production" }, allow), "local is fine with the flag");
}

async function main() {
  guardTests();
  assertMcTestDatabaseUrl();
  const db = new PrismaClient();
  const env = { DATABASE_URL: process.env.DATABASE_URL };
  try {
    const mk = (email: string, fullName: string, extra: Record<string, unknown> = {}) =>
      db.user.create({ data: { companyId: A, email, fullName, passwordHash: "$2a$10$syntheticsyntheticsyntheticsyntheticsyntheticsynthe", role: "FIELD", ...extra } });
    await db.company.create({ data: { id: "cmp_mc_bfcli_b", name: "Backfill CLI B", code: "bfcli-b", status: "ACTIVE", blobPrefix: "c/cmp_mc_bfcli_b/" } });
    const one = await mk("Dup.Person@Example.invalid", "Dup Person");
    const two = await db.user.create({ data: { companyId: "cmp_mc_bfcli_b", email: " dup.person@EXAMPLE.invalid ", fullName: "Dup Other", passwordHash: "x", role: "FIELD" } });
    const solo = await mk("solo@example.invalid", "Solo");
    const blank = await mk("   ", "No Email");
    await mk("fine@example.invalid", "Fine Person");

    // 1. --preflight reports every blocking finding, ids only (no email), exits non-zero, writes nothing.
    const before = { accounts: await db.account.count(), users: await db.user.findMany({ select: { id: true, accountId: true, updatedAt: true }, orderBy: { id: "asc" } }) };
    const pre = await runBackfillCli(db, ["--preflight"], env);
    assert.equal(pre.exitCode, 2);
    assert.equal(pre.output.mode, "preflight");
    assert.deepEqual((pre.output.duplicateGroups as Array<{ userIds: string[] }>), [{ userIds: [one.id, two.id].sort() }], "duplicate emails are found case-insensitively across companies");
    assert.deepEqual(pre.output.missingEmail, [blank.id]);
    assert.deepEqual(pre.output.unsplittableName, [solo.id]);
    assert.equal(pre.output.blocking, true);
    assert.equal(pre.output.expectedAccounts, 3, "distinct non-empty emails: dup.person, solo, fine");
    assert.ok(!JSON.stringify(pre.output).includes("@"), "no email in the output");
    assert.equal(await db.account.count(), before.accounts, "preflight wrote no account");
    assert.deepEqual(await db.user.findMany({ select: { id: true, accountId: true, updatedAt: true }, orderBy: { id: "asc" } }), before.users, "preflight changed no user row");
    // The database itself refuses a write in that mode.
    await assert.rejects(db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
      await tx.user.updateMany({ data: { title: "x" } });
    }), /read-only transaction|25006/);
    // The real run is blocked by the same findings and writes nothing.
    await assert.rejects(runBackfillCli(db, [], env), /Backfill refused: pre-flight found 1 duplicate/);
    assert.equal(await db.account.count(), 0);

    // 2. A clean database: preflight exits 0, the run needs no flag locally and creates the accounts.
    await db.user.update({ where: { id: two.id }, data: { email: "other.person@example.invalid" } });
    await db.user.update({ where: { id: solo.id }, data: { fullName: "Solo Person" } });
    await db.user.update({ where: { id: blank.id }, data: { email: "blank.fixed@example.invalid" } });
    const clean = await runBackfillCli(db, ["--preflight"], env);
    assert.equal(clean.exitCode, 0);
    assert.equal(clean.output.expectedAccounts, await db.user.count());
    assert.equal(await db.account.count(), 0, "still nothing written");
    const ran = await runBackfillCli(db, [], env);
    assert.equal(ran.exitCode, 0);
    assert.equal(ran.output.accountsCreated, await db.user.count());
    assert.equal(ran.output.accountsCreated, clean.output.expectedAccounts, "the preflight count is the count the run creates");
    console.log("backfill cli passed: --allow-production is required for a production target and the host guard stays (unlisted hosts refused even with the flag); --preflight finds duplicate (case-insensitive), missing-email and one-word-name rows, exits 2 and writes nothing");
  } finally {
    await db.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
