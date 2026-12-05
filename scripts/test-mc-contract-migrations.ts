// Wave 1 contract step (Sentinel "Contract migrations 100300/100500 ship with Wave 1"): 100300 and 100500 live in prisma/contract-migrations,
// out of reach of the pre-deploy `prisma migrate deploy`, and are applied only by scripts/migrate-contract.ts, after the new app is live.
// Proves: the pre-deploy never applies them (old code still inserts without companyId); every gate refuses and writes nothing; the apply
// is ordered (100300 then 100500), idempotent and leaves the history clean for later plain deploys; the down files undo it and it re-applies.
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

import { backfillAccounts } from "./lib/account-backfill";
import {
  CONFIRM_FLAG, CONTRACT_CFK_WHERE, CONTRACT_DIR, CONTRACT_MIGRATIONS, DROP_DEFAULT, EXPECTED_CFK_COUNT, RATE_HISTORY, TENANT_TABLE_COUNT, VALIDATE_FKS,
  assertContractExcluded, assertContractTarget, contractTenantTables, loadContractTree, parseContractArgs, runContract
} from "./lib/contract-migrations";
import { assertMcTestDatabaseUrl, createScratchDb, executeSqlFile, migrateDeploy, migrateResolveRolledBack, schemaDrift, seedSyntheticRows } from "./lib/mc-test-db";

const ROOT = process.cwd();
const quiet = () => undefined;
const names = CONTRACT_MIGRATIONS.map((m) => m.name);

function staticChecks() {
  assert.deepEqual(loadContractTree(ROOT), [VALIDATE_FKS, DROP_DEFAULT, RATE_HISTORY], "the contract dir holds exactly 100300, 100500, then the rate-history step, byte for byte");
  assertContractExcluded(ROOT);
  for (const n of names) {
    assert.ok(!fs.existsSync(path.join(ROOT, "prisma/migrations", n)), `${n} is not in prisma/migrations (the pre-deploy deploy cannot see it)`);
    assert.ok(fs.existsSync(path.join(ROOT, "prisma/rollback", `${n}.down.sql`)), `${n} keeps its down file`);
  }
  assert.ok(fs.readFileSync(path.join(ROOT, "package.json"), "utf8").includes("migrate-contract.ts --assert-excluded && prisma migrate deploy"), "db:migrate:deploy asserts the exclusion first");

  // Tampered, extra, or misplaced contract files are refused.
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "contract-root-"));
  try {
    fs.mkdirSync(path.join(tmp, "prisma/migrations"), { recursive: true });
    fs.cpSync(path.join(ROOT, CONTRACT_DIR), path.join(tmp, CONTRACT_DIR), { recursive: true });
    assert.deepEqual(loadContractTree(tmp), names);
    const sql = path.join(tmp, CONTRACT_DIR, DROP_DEFAULT, "migration.sql");
    const original = fs.readFileSync(sql);
    fs.appendFileSync(sql, "\n-- tampered\n");
    assert.throws(() => loadContractTree(tmp), /differs from the reviewed file/);
    fs.writeFileSync(sql, original);
    fs.mkdirSync(path.join(tmp, CONTRACT_DIR, "20261203100900_extra"));
    assert.throws(() => loadContractTree(tmp), /must contain exactly/);
    fs.rmSync(path.join(tmp, CONTRACT_DIR, "20261203100900_extra"), { recursive: true });
    fs.cpSync(path.join(tmp, CONTRACT_DIR, DROP_DEFAULT), path.join(tmp, "prisma/migrations", DROP_DEFAULT), { recursive: true });
    assert.throws(() => assertContractExcluded(tmp), /must stay in prisma\/contract-migrations/);
    assert.throws(() => loadContractTree(tmp), /must stay in prisma\/contract-migrations/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }

  // Options: unknown flags refused, no mode = read-only, one mode only.
  assert.throws(() => parseContractArgs(["--force"]), /Unknown option/);
  assert.throws(() => parseContractArgs(["--check", "--apply"]), /Choose one/);
  assert.equal(parseContractArgs([]).mode, "check");
  assert.equal(parseContractArgs(["--apply"]).mode, "apply");

  // Target guard (pure; nothing connects).
  const prod = { DATABASE_URL: "postgresql://u:p@ep-fake-prod-00000000.c-5.us-east-1.aws.neon.tech/neondb", GEOFIELDS_PROD_DB_HOSTS: "ep-fake-prod-00000000.c-5.us-east-1.aws.neon.tech" };
  const apply = parseContractArgs(["--apply"]);
  assert.throws(() => assertContractTarget(prod, apply), /production database host|--allow-production/, "apply on production without the flag is refused");
  assert.throws(() => assertContractTarget(prod, parseContractArgs(["--apply", "--allow-production"])), new RegExp(CONFIRM_FLAG), "apply on production without the app-live confirmation is refused");
  assert.equal(assertContractTarget(prod, parseContractArgs(["--apply", "--allow-production", CONFIRM_FLAG])).local, false);
  assert.throws(() => assertContractTarget({ ...prod, GEOFIELDS_PROD_DB_HOSTS: undefined }, parseContractArgs(["--apply", "--allow-production", CONFIRM_FLAG])), /GEOFIELDS_PROD_DB_HOSTS is not set/);
  assert.throws(() => assertContractTarget({ ...prod, GEOFIELDS_PROD_DB_HOSTS: "ep-fake-other-11111111.c-5.us-east-1.aws.neon.tech" }, parseContractArgs(["--apply", "--allow-production", CONFIRM_FLAG])), /not listed/);
  const pooled = { ...prod, DATABASE_URL: "postgresql://u:p@ep-fake-prod-00000000-pooler.c-5.us-east-1.aws.neon.tech/neondb" };
  assert.throws(() => assertContractTarget(pooled, parseContractArgs(["--apply", "--allow-production", CONFIRM_FLAG])), /pooled/);
  assert.equal(assertContractTarget({ DATABASE_URL: "postgresql://u@127.0.0.1:5432/geofields_mc_x" }, apply).local, true, "a local disposable DB needs no production flags");
  assert.throws(() => assertContractTarget({}, apply), /DATABASE_URL is not set/);
}

const hasNames = async (db: PrismaClient) => (await db.$queryRawUnsafe<Array<{ migration_name: string; ok: boolean }>>(
  `SELECT migration_name, finished_at IS NOT NULL AND rolled_back_at IS NULL AS ok FROM "_prisma_migrations" WHERE migration_name IN ('${VALIDATE_FKS}', '${DROP_DEFAULT}', '${RATE_HISTORY}') ORDER BY 1`)).filter((r) => r.ok).map((r) => r.migration_name);
const defaults = async (db: PrismaClient) => Number((await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'companyId' AND column_default IS NOT NULL`))[0].n);
const tenantNotNull = async (db: PrismaClient) => Number((await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'companyId' AND is_nullable = 'NO' AND table_name = ANY($1)`, contractTenantTables(ROOT)))[0].n);
const unvalidated = async (db: PrismaClient) => Number((await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM pg_constraint WHERE conname LIKE 'cfk\\_%' AND NOT convalidated`))[0].n);
const run = (db: PrismaClient, url: string, args: string[]) => runContract(db, args, { DATABASE_URL: url }, { log: quiet });
const failing = (r: { output: Record<string, unknown> }) => (r.output.gates as Array<{ gate: string; ok: boolean }>).filter((g) => !g.ok).map((g) => g.gate.split(" ")[0] + " " + g.gate.split(" ").slice(1, 4).join(" "));

async function main() {
  assertMcTestDatabaseUrl();
  staticChecks();

  // ---- Scenario 1: the real order of events. Pre-deploy, old code, gates, apply, later deploy, down files, re-apply.
  const s1 = await createScratchDb("ct1");
  const db = new PrismaClient({ datasourceUrl: s1.url });
  try {
    const pre = migrateDeploy(s1.url); // exactly what `prisma migrate deploy` applies: prisma/migrations only
    assert.ok(!pre.includes("100300") && !pre.includes("100500"));
    assert.deepEqual(await hasNames(db), [], "the pre-deploy deploy applied neither contract migration");
    assert.equal(await defaults(db), TENANT_TABLE_COUNT, "the transitional default is still on all 42 tables");
    assert.equal(Number((await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'ProjectBillingRateItem_projectId_itemCode_key'`))[0].n), 1, "the pre-deploy keeps the old (projectId, itemCode) unique (the new code works on it)");
    assert.ok((await unvalidated(db)) > 0, "the composite FKs are still NOT VALID after the pre-deploy");
    // Old code (bfb2bde) inserts without companyId: it must still work between pre-deploy and the contract step.
    await db.$executeRawUnsafe(`INSERT INTO "Client" (id, name, "updatedAt") VALUES ('old_app_client', 'Old App Client', now())`);
    await seedSyntheticRows(db, { rowsPerTable: 2, companyId: "cmp_geofields" });

    // Gates refuse and write nothing.
    let r = await run(db, s1.url, ["--apply"]);
    assert.equal(r.exitCode, 1);
    assert.deepEqual(failing(r), ["G3 accounts backfill done"], "accounts backfill not run yet: only G3 refuses");
    assert.deepEqual(await hasNames(db), [], "a refused apply writes nothing");
    await db.$executeRawUnsafe(`UPDATE "User" SET "fullName" = 'Test Person ' || id`); // the synthetic names must split into first name and surname for the backfill
    await backfillAccounts(db);

    r = await run(db, s1.url, []);
    assert.equal(r.exitCode, 0, JSON.stringify(r.output.gates));
    assert.deepEqual(r.output.pending, names);
    assert.deepEqual(await hasNames(db), [], "--check (and no flag at all) never writes");
    assert.equal(await defaults(db), TENANT_TABLE_COUNT);

    // G0: an unfinished migration row.
    await db.$executeRawUnsafe(`INSERT INTO "_prisma_migrations" (id, checksum, migration_name, started_at, applied_steps_count) VALUES ('ct-failed', 'x', '29990101000000_failed', now(), 0)`);
    r = await run(db, s1.url, ["--apply"]);
    assert.equal(r.exitCode, 1); assert.deepEqual(failing(r), ["G0 no failed unresolved"]);
    assert.deepEqual(await hasNames(db), []);
    await db.$executeRawUnsafe(`DELETE FROM "_prisma_migrations" WHERE id = 'ct-failed'`);

    // G2: a second company; a row of another company.
    await db.$executeRawUnsafe(`INSERT INTO "Company" (id, name, code, "blobPrefix", "updatedAt") VALUES ('cmp_acme', 'Acme', 'acme-drilling', 'c/cmp_acme/', now())`);
    r = await run(db, s1.url, ["--apply"]);
    assert.equal(r.exitCode, 1); assert.ok(failing(r).some((g) => g.startsWith("G2 exactly one")), failing(r).join("|"));
    assert.ok(failing(r).some((g) => g.startsWith("G2 no tenant row")) === false);
    await db.$executeRawUnsafe(`INSERT INTO "Client" (id, name, "companyId", "updatedAt") VALUES ('acme_client', 'Acme Client', 'cmp_acme', now())`);
    r = await run(db, s1.url, ["--apply"]);
    assert.ok(failing(r).some((g) => g.startsWith("G2 no tenant row")));
    await db.$executeRawUnsafe(`DELETE FROM "Client" WHERE id = 'acme_client'`);
    await db.$executeRawUnsafe(`DELETE FROM "Company" WHERE id = 'cmp_acme'`);

    // G1: a child row whose parent is missing in its company (the FKs are NOT VALID, so an existing row can be bad: write one with FK triggers off).
    const [fk] = await db.$queryRawUnsafe<Array<{ child: string; col: string }>>(`
      SELECT c.conrelid::regclass::text AS child, (SELECT a.attname::text FROM unnest(c.conkey) k(n) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n WHERE a.attname <> 'companyId' LIMIT 1) AS col
      FROM pg_constraint c WHERE c.conname LIKE 'cfk\\_%' AND c.conrelid::regclass::text = '"Project"' ORDER BY c.conname LIMIT 1`);
    assert.ok(fk?.col, "found a composite FK on Project");
    const originals = await db.$queryRawUnsafe<Array<{ id: string; v: string | null }>>(`SELECT id, "${fk.col}" AS v FROM "Project"`);
    const withoutFkChecks = (sql: string, ...args: unknown[]) => db.$transaction(async (tx) => {
      await tx.$executeRawUnsafe(`SET LOCAL session_replication_role = replica`);
      await tx.$executeRawUnsafe(sql, ...args);
    });
    await withoutFkChecks(`UPDATE "Project" SET "${fk.col}" = 'zz_missing_parent'`);
    r = await run(db, s1.url, ["--apply"]);
    assert.equal(r.exitCode, 1);
    assert.ok(failing(r).some((g) => g.startsWith("G1 no child row")), failing(r).join("|"));
    assert.deepEqual(await hasNames(db), [], "a refused apply writes nothing");
    for (const o of originals) await withoutFkChecks(`UPDATE "Project" SET "${fk.col}" = $1 WHERE id = $2`, o.v, o.id);
    r = await run(db, s1.url, []);
    assert.equal(r.exitCode, 0, JSON.stringify(failing(r)));

    // Apply: all three, in order, nothing else. (Out of order for Prisma too: 100600+ were applied before these two.)
    r = await run(db, s1.url, ["--apply"]);
    assert.equal(r.exitCode, 0, JSON.stringify(r.output));
    assert.equal(r.output.result, "applied");
    assert.deepEqual(await hasNames(db), names);
    const order = await db.$queryRawUnsafe<Array<{ migration_name: string }>>(`SELECT migration_name FROM "_prisma_migrations" WHERE migration_name IN ('${VALIDATE_FKS}', '${DROP_DEFAULT}', '${RATE_HISTORY}') ORDER BY finished_at, migration_name`);
    assert.deepEqual(order.map((o) => o.migration_name), names, "100300, then 100500, then the rate-history step");
    assert.equal(await defaults(db), 0, "no companyId default is left");
    assert.equal(await unvalidated(db), 0, "every composite FK is validated");
    assert.equal(Number((await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM pg_constraint WHERE ${CONTRACT_CFK_WHERE}`))[0].n), EXPECTED_CFK_COUNT, "the 106 contract-step rows (later expand tables are not counted)");
    assert.equal(await tenantNotNull(db), TENANT_TABLE_COUNT, "NOT NULL is kept on all 42");
    await assert.rejects(db.$executeRawUnsafe(`INSERT INTO "Client" (id, name, "updatedAt") VALUES ('old_app_after', 'Old App After', now())`), /23502/, "old code (no companyId) now fails: that is why this step waits for the new app");
    await db.$executeRawUnsafe(`INSERT INTO "Client" (id, name, "companyId", "updatedAt") VALUES ('new_app_after', 'New App After', 'cmp_geofields', now())`);
    const unexpected = schemaDrift(s1.url).script.split("\n").filter((l) => l.trim() && !l.startsWith("--") && !/DROP CONSTRAINT "cfk_/.test(l));
    assert.deepEqual(unexpected, [], "no default drift against schema.prisma after the contract step");

    // Idempotent; a later plain deploy tolerates the history rows for migrations that are not in prisma/migrations.
    r = await run(db, s1.url, ["--apply"]);
    assert.equal(r.exitCode, 0); assert.equal(r.output.result, "already applied, nothing to do");
    assert.match(migrateDeploy(s1.url), /No pending migrations/);
    assert.deepEqual(await hasNames(db), names);

    // Down files (newest first), as in the runbook; then the step applies again.
    const oldUnique = async () => Number((await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'ProjectBillingRateItem_projectId_itemCode_key'`))[0].n);
    assert.equal(await oldUnique(), 0, "the rate-history step dropped the old (projectId, itemCode) unique");
    executeSqlFile(s1.url, path.join(ROOT, "prisma/rollback", `${RATE_HISTORY}.down.sql`));
    assert.equal(await oldUnique(), 1, "RATE_HISTORY.down puts the old unique back");
    executeSqlFile(s1.url, path.join(ROOT, "prisma/rollback", `${DROP_DEFAULT}.down.sql`));
    executeSqlFile(s1.url, path.join(ROOT, "prisma/rollback", `${VALIDATE_FKS}.down.sql`));
    assert.deepEqual(await hasNames(db), [], "the down files remove the history rows");
    assert.equal(await defaults(db), TENANT_TABLE_COUNT, "100500.down puts the default back on all 42");
    await db.$executeRawUnsafe(`INSERT INTO "Client" (id, name, "updatedAt") VALUES ('old_app_after_down', 'Old App After Down', now())`);
    r = await run(db, s1.url, ["--apply"]);
    assert.equal(r.exitCode, 0, JSON.stringify(failing(r))); assert.equal(r.output.result, "applied");
    assert.equal(await defaults(db), 0);
  } finally {
    await db.$disconnect();
    await s1.drop();
  }

  // ---- Scenario 2: the pre-deploy has not finished (a regular migration is still pending): refuse, write nothing.
  const s2 = await createScratchDb("ct2");
  const db2 = new PrismaClient({ datasourceUrl: s2.url });
  try {
    const regular = fs.readdirSync(path.join(ROOT, "prisma/migrations")).filter((n) => /^\d{14}_/.test(n)).sort();
    const last = regular[regular.length - 1];
    migrateDeploy(s2.url, (n) => n !== last);
    const r = await run(db2, s2.url, ["--apply"]);
    assert.equal(r.exitCode, 1);
    assert.ok(failing(r).some((g) => g.startsWith("P pre-deploy")), failing(r).join("|"));
    assert.deepEqual(await hasNames(db2), []);
    assert.equal(await defaults(db2), TENANT_TABLE_COUNT);
  } finally {
    await db2.$disconnect();
    await s2.drop();
  }

  // ---- Scenario 3 (Sentinel M8): a held lock makes 100500 fail on lock_timeout. 100300 stays applied, 100500 changes nothing, and
  // `migrate resolve --rolled-back` plus a re-run finishes the job.
  const s3 = await createScratchDb("ct3");
  const db3 = new PrismaClient({ datasourceUrl: s3.url });
  const holder = new PrismaClient({ datasourceUrl: s3.url });
  try {
    migrateDeploy(s3.url);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => { locked = resolve; });
    const tx = holder.$transaction(async (t) => {
      await t.$executeRawUnsafe(`LOCK TABLE "Rig" IN ACCESS SHARE MODE`); // blocks DROP DEFAULT (ACCESS EXCLUSIVE), not VALIDATE
      locked();
      await held;
    }, { timeout: 120_000, maxWait: 10_000 });
    await isLocked;
    const started = Date.now();
    await assert.rejects(run(db3, s3.url, ["--apply"]), /lock timeout|55P03|P3018|failed/i, "100500 fails on the lock timeout");
    assert.ok(Date.now() - started < 60_000, "failed fast");
    release();
    await tx;
    assert.equal(await defaults(db3), TENANT_TABLE_COUNT, "the failed 100500 rolled back as a whole: every default is still there");
    assert.equal(await unvalidated(db3), 0, "100300 had already applied");
    assert.deepEqual(await hasNames(db3), [VALIDATE_FKS]);
    const blocked = await run(db3, s3.url, ["--apply"]);
    assert.equal(blocked.exitCode, 1);
    assert.ok(failing(blocked).some((g) => g.startsWith("G0 no failed")), "a failed unresolved row blocks the next run until it is resolved");
    migrateResolveRolledBack(s3.url, DROP_DEFAULT);
    const again = await run(db3, s3.url, ["--apply"]);
    assert.equal(again.exitCode, 0, JSON.stringify(again.output));
    assert.equal(await defaults(db3), 0);
    assert.deepEqual(await hasNames(db3), names);
  } finally {
    await holder.$disconnect();
    await db3.$disconnect();
    await s3.drop();
  }

  // ---- Scenario 4 (Sentinel S4): a held lock makes 100300 fail on lock_timeout, before 100500 starts.
  // A failed 100300 row blocks 100500 until `migrate resolve --rolled-back` of THAT name, then a re-run applies both.
  const s4 = await createScratchDb("ct4");
  const db4 = new PrismaClient({ datasourceUrl: s4.url });
  const holder4 = new PrismaClient({ datasourceUrl: s4.url });
  try {
    migrateDeploy(s4.url);
    let release4!: () => void;
    const held4 = new Promise<void>((resolve) => { release4 = resolve; });
    let locked4!: () => void;
    const isLocked4 = new Promise<void>((resolve) => { locked4 = resolve; });
    const tx4 = holder4.$transaction(async (t) => {
      // SHARE ROW EXCLUSIVE conflicts with VALIDATE (SHARE UPDATE EXCLUSIVE), so 100300 fails first; 100500 never starts.
      await t.$executeRawUnsafe(`LOCK TABLE "Project" IN SHARE ROW EXCLUSIVE MODE`);
      locked4();
      await held4;
    }, { timeout: 120_000, maxWait: 10_000 });
    await isLocked4;
    const started4 = Date.now();
    await assert.rejects(run(db4, s4.url, ["--apply"]), /lock timeout|55P03|P3018|failed/i, "100300 fails on the lock timeout");
    assert.ok(Date.now() - started4 < 60_000, "failed fast");
    release4();
    await tx4;
    assert.ok((await unvalidated(db4)) > 0, "the failed 100300 rolled back as a whole: composite FKs are still NOT VALID");
    assert.equal(await defaults(db4), TENANT_TABLE_COUNT, "100500 never started: every default is still there");
    assert.deepEqual(await hasNames(db4), []);
    const blocked4 = await run(db4, s4.url, ["--apply"]);
    assert.equal(blocked4.exitCode, 1);
    assert.ok(failing(blocked4).some((g) => g.startsWith("G0 no failed")), "a failed unresolved 100300 row blocks 100500 until it is resolved");
    migrateResolveRolledBack(s4.url, VALIDATE_FKS);
    const again4 = await run(db4, s4.url, ["--apply"]);
    assert.equal(again4.exitCode, 0, JSON.stringify(again4.output));
    assert.equal(await unvalidated(db4), 0);
    assert.equal(await defaults(db4), 0);
    assert.deepEqual(await hasNames(db4), names);
  } finally {
    await holder4.$disconnect();
    await db4.$disconnect();
    await s4.drop();
  }

  console.log("contract migrations passed: 100300/100500 are outside prisma/migrations; the pre-deploy never applies them (old code still inserts); every gate refuses and writes nothing; apply is ordered, idempotent and drift-free; down files undo it; a lock timeout on 100300 or 100500 is recoverable");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
