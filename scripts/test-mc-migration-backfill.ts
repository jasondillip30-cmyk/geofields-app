// Multi-company phase 1: migrations A + B1 on a fresh DB that already holds synthetic data.
// Proves every existing row is backfilled to company #1, nothing is lost, the backfill is idempotent,
// and the schema has no drift. Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { applyContractTree, CONTRACT_DIR, TENANT_TABLE_COUNT } from "./lib/contract-migrations";
import {
  MC_MIGRATION_PREFIX, assertMcTestDatabaseUrl, createScratchDb, executeSqlFile, listAppTables, migrateDeploy, migrateResolveRolledBack,
  schemaDrift, seedSyntheticRows
} from "./lib/mc-test-db";

const C1 = "cmp_geofields";
const MIG_DIR = path.join(process.cwd(), "prisma/migrations");
const A = "20261203100000_mc_company_expand";
const B1 = "20261203100100_mc_company_backfill_not_null";
const B2 = "20261203100200_mc_composite_tenant_fks";
const DROP_DEFAULT = "20261203100500_mc_drop_company_default";
const RATE_HISTORY = "20261204180000_wave2_rate_history";
const B3 = "20261203100300_mc_validate_composite_tenant_fks";
const ROLLBACK_DIR = path.join(process.cwd(), "prisma/rollback");
const CONTRACT_PATH = path.join(process.cwd(), CONTRACT_DIR);

/**
 * Wave 1 (Sentinel "Contract migrations 100300/100500 ship with Wave 1"): these two ship with Wave 1 but run as a SEPARATE post-deploy step
 * (scripts/migrate-contract.ts), after the new app is live. They live in prisma/contract-migrations, so `prisma migrate deploy` (the
 * pre-deploy step, step 4 below) never applies them. scripts/test-mc-contract-migrations.ts tests the guarded script; this test checks the SQL itself.
 */
function inContractDir(name: string) {
  return fs.existsSync(path.join(CONTRACT_PATH, name, "migration.sql"));
}

async function counts(db: PrismaClient, tables: string[]) {
  const out: Record<string, number> = {};
  for (const t of tables) out[t] = Number((await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "${t}"`))[0].n);
  return out;
}

async function main() {
  assertMcTestDatabaseUrl();
  const scratch = await createScratchDb("mig");
  const db = new PrismaClient({ datasourceUrl: scratch.url });
  try {
    // 1. Pre-multi-company schema with synthetic data in every table.
    migrateDeploy(scratch.url, (name) => name < MC_MIGRATION_PREFIX);
    const preTables = await listAppTables(db);
    assert.ok(!preTables.includes("Company"));
    const seeded = await seedSyntheticRows(db, { rowsPerTable: 3 });
    assert.equal(seeded.tables.length, 43, "synthetic rows in all 43 pre-existing tables (42 tenant + Role)");
    const tenantTables = preTables.filter((t) => t !== "Role");
    // Full shape (columns + indexes) before multi-company, compared again after the rollback.
    const shape = async () => ({
      columns: await db.$queryRawUnsafe<unknown[]>(`SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name <> '_prisma_migrations' ORDER BY 1, 2`),
      indexes: await db.$queryRawUnsafe<unknown[]>(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1`)
    });
    const preShape = await shape();
    const before = await counts(db, preTables);
    for (const [t, n] of Object.entries(before)) assert.equal(n, 3, `${t} seeded`);

    // 2. Migration A only: column exists, still NULL, company #1 present.
    migrateDeploy(scratch.url, (name) => name < MC_MIGRATION_PREFIX || name === A);
    for (const t of tenantTables) {
      const nulls = Number((await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "${t}" WHERE "companyId" IS NULL`))[0].n);
      assert.equal(nulls, 3, `${t}: rows are untouched by migration A`);
    }
    // 3. A row written by old code between A and B1 (no companyId) is still backfilled.
    await db.$executeRawUnsafe(`INSERT INTO "Client" ("id", "name", "createdAt", "updatedAt") VALUES ('mc_between', 'mc-between-client', now(), now())`);

    // 4. All migrations (B1 and anything after it).
    migrateDeploy(scratch.url);
    const after = await counts(db, preTables);
    assert.deepEqual(after, { ...before, Client: before.Client + 1 }, "row counts unchanged by the backfill");
    // Pre-deploy state: 100300/100500 are NOT in prisma/migrations, so the deploy above applied neither: the default is still on every tenant table
    // (the live app that does not send companyId keeps working) and the composite FKs are still NOT VALID.
    for (const name of [B3, DROP_DEFAULT, RATE_HISTORY]) {
      assert.ok(!fs.existsSync(path.join(MIG_DIR, name)), `${name} must stay out of prisma/migrations (the pre-deploy deploy would apply it)`);
      assert.ok(inContractDir(name), `${name} is in ${CONTRACT_DIR}`);
      assert.equal(Number((await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "_prisma_migrations" WHERE migration_name = $1`, name))[0].n), 0, `${name} is not applied by the pre-deploy deploy`);
    }
    const defaultsLeft = async () => Number((await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'companyId' AND column_default IS NOT NULL`))[0].n);
    assert.equal(await defaultsLeft(), TENANT_TABLE_COUNT, "pre-deploy: the transitional default is on all 42 tenant tables");
    assert.ok(Number((await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM pg_constraint WHERE conname LIKE 'cfk\\_%' AND NOT convalidated`))[0].n) > 0, "pre-deploy: composite FKs are still NOT VALID");
    await db.$executeRawUnsafe(`INSERT INTO "Client" ("id", "name", "updatedAt") VALUES ('mc_old_app', 'mc-old-app-client', now())`); // the old app, between pre-deploy and the contract step
    await db.$executeRawUnsafe(`DELETE FROM "Client" WHERE id = 'mc_old_app'`);

    // Post-deploy contract step: 100300 then 100500, applied out of order (100600+ are already applied) through the same tree builder the script uses.
    applyContractTree(scratch.url);
    assert.equal(await defaultsLeft(), 0, "post-deploy: no companyId default is left");
    const appliedNames = (await db.$queryRawUnsafe<Array<{ migration_name: string }>>(`SELECT migration_name FROM "_prisma_migrations" WHERE migration_name IN ('${B3}', '${DROP_DEFAULT}') AND finished_at IS NOT NULL ORDER BY finished_at, migration_name`)).map((r) => r.migration_name);
    assert.deepEqual(appliedNames, [B3, DROP_DEFAULT], "both applied, 100300 first");

    for (const t of tenantTables) {
      const rows = await db.$queryRawUnsafe<Array<{ companyId: string | null; n: bigint }>>(`SELECT "companyId", count(*) AS n FROM "${t}" GROUP BY 1`);
      assert.deepEqual(rows.map((r) => r.companyId), [C1], `${t}: every row belongs to company #1`);
      const col = await db.$queryRawUnsafe<Array<{ is_nullable: string; column_default: string }>>(
        `SELECT is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = 'companyId'`, t);
      assert.equal(col[0].is_nullable, "NO", `${t}.companyId is NOT NULL`);
      assert.equal(col[0].column_default, null, `${t}.companyId has no default after the contract step`);
    }
    const roleCols = await db.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM information_schema.columns WHERE table_name = 'Role' AND column_name = 'companyId'`);
    assert.equal(roleCols.length, 0, "Role stays global");
    const companies = await db.$queryRawUnsafe<Array<{ id: string; code: string; status: string; blobPrefix: string }>>(`SELECT id, code, status::text AS status, "blobPrefix" FROM "Company"`);
    assert.deepEqual(companies, [{ id: C1, code: "geofields", status: "ACTIVE", blobPrefix: "c/cmp_geofields/" }]);

    // 5. Idempotent: running B1 (company insert + backfill) twice and B2 (composite FKs) again changes nothing (no row versions touched).
    const xmins = async () => (await db.$queryRawUnsafe<Array<{ s: string }>>(`SELECT string_agg(xmin::text, ',' ORDER BY id) AS s FROM "Expense"`))[0].s;
    const x0 = await xmins();
    executeSqlFile(scratch.url, path.join(MIG_DIR, B1, "migration.sql"));
    executeSqlFile(scratch.url, path.join(MIG_DIR, B1, "migration.sql"));
    executeSqlFile(scratch.url, path.join(MIG_DIR, B2, "migration.sql"));
    executeSqlFile(scratch.url, path.join(CONTRACT_PATH, B3, "migration.sql"));
    // B1 sets the transitional default again; the contract drop-default migration (re-runnable) removes it.
    executeSqlFile(scratch.url, path.join(CONTRACT_PATH, DROP_DEFAULT, "migration.sql"));
    executeSqlFile(scratch.url, path.join(CONTRACT_PATH, DROP_DEFAULT, "migration.sql"));
    assert.equal(await xmins(), x0, "re-running the backfill rewrote no rows");
    assert.deepEqual(await counts(db, [...preTables, "Company"]), { ...after, Company: 1 });

    const unvalidated = await db.$queryRawUnsafe<unknown[]>(`SELECT conname FROM pg_constraint WHERE conname LIKE 'cfk\\_%' AND NOT convalidated`);
    assert.deepEqual(unvalidated, [], "B3 validated every composite FK");
    assert.equal(Number((await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM pg_constraint WHERE conname LIKE 'cfk\\_%'`))[0].n), 109, "102 from phase 1 + 4 from the accounts expand migration + 2 from the drilling-summary expand migration + 1 from the safety-hours expand migration");

    // 6. Constraints: NOT NULL, FK to Company, code format CHECK, blob prefix CHECK, transitional default.
    await assert.rejects(db.$executeRawUnsafe(`UPDATE "Rig" SET "companyId" = NULL`), /23502/);
    await assert.rejects(db.$executeRawUnsafe(`INSERT INTO "Client" (id, name, "updatedAt") VALUES ('cli_nodefault', 'No Company', now())`), /23502/, "an insert without companyId is refused");
    await assert.rejects(db.$executeRawUnsafe(`UPDATE "Rig" SET "companyId" = 'cmp_missing'`), /23001|23503/); // 23503 (FK, incl. a composite FK from a child row) or 23001 (RESTRICT), whichever Postgres checks first
    for (const code of ["GeoFields", "ab", "12345", "-acme", "acme-", "acme--drilling", "acme_drilling", "a".repeat(33)]) {
      await assert.rejects(
        db.$executeRawUnsafe(`INSERT INTO "Company" (id, name, code, status, "blobPrefix", "updatedAt") VALUES ('cmp_bad', 'Bad', $1, 'PENDING_PAYMENT', 'c/cmp_bad/', now())`, code),
        /23514/, `code ${JSON.stringify(code)} must be rejected`);
    }
    await assert.rejects(db.$executeRawUnsafe(`INSERT INTO "Company" (id, name, code, status, "blobPrefix", "updatedAt") VALUES ('cmp_x', 'X', 'acme-drilling', 'PENDING_PAYMENT', 'c/other/', now())`), /23514/);
    await db.$executeRawUnsafe(`INSERT INTO "Company" (id, name, code, "blobPrefix", "updatedAt") VALUES ('cmp_acme', 'Acme', 'acme-drilling', 'c/cmp_acme/', now())`);
    assert.equal((await db.$queryRawUnsafe<Array<{ status: string }>>(`SELECT status::text AS status FROM "Company" WHERE id = 'cmp_acme'`))[0].status, "PENDING_PAYMENT", "new companies default to PENDING_PAYMENT");
    await assert.rejects(db.$executeRawUnsafe(`INSERT INTO "Company" (id, name, code, "blobPrefix", "updatedAt") VALUES ('cmp_acme2', 'Acme 2', 'acme-drilling', 'c/cmp_acme2/', now())`), /23505/);
    await assert.rejects(db.$executeRawUnsafe(`DELETE FROM "Company" WHERE id = $1`, C1), /23001|23503/, "company #1 cannot be deleted while it owns rows"); // PG17: 23503, PG19: 23001 (ON DELETE RESTRICT)

    // Phase 2 index migration: company-leading indexes exist; the company-less AuditLog ones are gone.
    const leading = await db.$queryRawUnsafe<Array<{ indexname: string }>>(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexdef LIKE '%USING btree ("companyId", %' AND indexname LIKE '%\\_idx'`);
    assert.ok(leading.length >= 47, `company-leading indexes (${leading.length})`);
    const auditIdx = (await db.$queryRawUnsafe<Array<{ indexname: string }>>(`SELECT indexname FROM pg_indexes WHERE tablename = 'AuditLog' ORDER BY 1`)).map((r) => r.indexname);
    for (const old of ["AuditLog_createdAt_idx", "AuditLog_module_action_idx", "AuditLog_entityType_entityId_idx"]) assert.ok(!auditIdx.includes(old), old);

    // 7. No drift between the migrated DB and schema.prisma, except the composite tenant FKs that
    //    Prisma cannot express (named cfk_*, see the composite FK migration).
    const drift = schemaDrift(scratch.url);
    const unexpected = drift.script.split("\n").filter((l) => l.trim() && !l.startsWith("--") && !/DROP CONSTRAINT "cfk_/.test(l));
    assert.deepEqual(unexpected, [], "schema.prisma matches the migrations:\n" + drift.script);

    // 8. Rollback SQL (prisma/rollback/*.down.sql, newest first) returns the DB to the pre-multi-company shape
    //    with the data intact, and the migrations can then be applied again.
    const mcMigrations = fs.readdirSync(MIG_DIR).filter((n) => n >= MC_MIGRATION_PREFIX && /^\d{14}_/.test(n)).sort();
    const downs = fs.readdirSync(ROLLBACK_DIR).filter((f) => f.endsWith(".down.sql")).sort().reverse();
    const contractUps = [B3, DROP_DEFAULT, RATE_HISTORY];
    assert.ok(contractUps.every((n) => !mcMigrations.includes(n) && inContractDir(n)), "100300, 100500 and the rate-history step are in the contract dir, not in prisma/migrations");
    assert.deepEqual(downs.map((f) => f.replace(/\.down\.sql$/, "")).sort(), [...mcMigrations, ...contractUps].sort(), "every multi-company migration, including the two contract ones, has a down file");
    const withData = await counts(db, preTables);
    for (const down of downs) executeSqlFile(scratch.url, path.join(ROLLBACK_DIR, down));
    for (const down of downs) executeSqlFile(scratch.url, path.join(ROLLBACK_DIR, down)); // safe to re-run
    assert.deepEqual(await listAppTables(db), preTables, "Company table gone");
    assert.equal((await db.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'companyId'`)).length, 0);
    assert.equal((await db.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM pg_constraint WHERE conname LIKE 'cfk\\_%'`)).length, 0);
    assert.equal((await db.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM pg_type WHERE typname IN ('CompanyStatus', 'CompanyLockReason')`)).length, 0);
    assert.equal((await db.$queryRawUnsafe<unknown[]>(`SELECT 1 FROM "_prisma_migrations" WHERE migration_name >= '${MC_MIGRATION_PREFIX}'`)).length, 0);
    assert.deepEqual(await counts(db, preTables), withData, "rollback keeps every row");
    assert.deepEqual(await shape(), preShape, "rollback restores every pre-multi-company column and index (sessionVersion gone, AuditLog indexes back)");
    migrateDeploy(scratch.url);
    applyContractTree(scratch.url);
    assert.equal(await defaultsLeft(), 0, "re-applied after rollback, contract step included");
    assert.deepEqual(await counts(db, preTables), withData, "re-applied after rollback");
    assert.equal(Number((await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "User" WHERE "companyId" = '${C1}'`))[0].n), withData.User);

    console.log(`migration/backfill passed: ${tenantTables.length} tenant tables x 3 synthetic rows backfilled to ${C1}; idempotent re-run touched 0 rows; no drift; the contract step (100300, 100500) runs after the pre-deploy set; rollback SQL restores the old shape and everything re-applies`);
  } finally {
    await db.$disconnect();
    await scratch.drop();
  }
}

/** Sentinel F6: a migration blocked by a held lock fails fast (lock_timeout) and can be resolved and re-run. */
async function lockTimeoutCheck() {
  const scratch = await createScratchDb("lock");
  const holder = new PrismaClient({ datasourceUrl: scratch.url });
  try {
    migrateDeploy(scratch.url, (name) => name < MC_MIGRATION_PREFIX);
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => { locked = resolve; });
    const tx = holder.$transaction(async (t) => {
      await t.$executeRawUnsafe(`LOCK TABLE "User" IN ACCESS EXCLUSIVE MODE`);
      locked();
      await held;
    }, { timeout: 120_000, maxWait: 10_000 });
    await isLocked;
    const started = Date.now();
    assert.throws(() => migrateDeploy(scratch.url), /lock timeout|55P03/i, "migration A fails on the lock timeout");
    const waited = Date.now() - started;
    assert.ok(waited < 30_000, `failed fast (${waited} ms)`);
    release();
    await tx;
    migrateResolveRolledBack(scratch.url, A);
    migrateDeploy(scratch.url);
    const rows = await holder.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "_prisma_migrations" WHERE migration_name >= '${MC_MIGRATION_PREFIX}' AND finished_at IS NOT NULL`);
    assert.ok(Number(rows[0].n) >= 4, "all multi-company migrations applied after resolve");
    console.log(`lock timeout passed: blocked migration failed after ${waited} ms, resolved and re-applied cleanly`);
  } finally {
    await holder.$disconnect();
    await scratch.drop();
  }
}

main().then(() => (process.exitCode ? undefined : lockTimeoutCheck())).catch((error) => { console.error(error); process.exitCode = 1; });
