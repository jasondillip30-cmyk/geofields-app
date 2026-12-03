// Multi-company phase 1: migrations A + B1 on a fresh DB that already holds synthetic data.
// Proves every existing row is backfilled to company #1, nothing is lost, the backfill is idempotent,
// and the schema has no drift. Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import {
  MC_MIGRATION_PREFIX, assertMcTestDatabaseUrl, createScratchDb, executeSqlFile, listAppTables, migrateDeploy, schemaDrift, seedSyntheticRows
} from "./lib/mc-test-db";

const C1 = "cmp_geofields";
const MIG_DIR = path.join(process.cwd(), "prisma/migrations");
const A = "20261203100000_mc_company_expand";
const B1 = "20261203100100_mc_company_backfill_not_null";
const B2 = "20261203100200_mc_composite_tenant_fks";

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
    for (const t of tenantTables) {
      const rows = await db.$queryRawUnsafe<Array<{ companyId: string | null; n: bigint }>>(`SELECT "companyId", count(*) AS n FROM "${t}" GROUP BY 1`);
      assert.deepEqual(rows.map((r) => r.companyId), [C1], `${t}: every row belongs to company #1`);
      const col = await db.$queryRawUnsafe<Array<{ is_nullable: string; column_default: string }>>(
        `SELECT is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = 'companyId'`, t);
      assert.equal(col[0].is_nullable, "NO", `${t}.companyId is NOT NULL`);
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
    assert.equal(await xmins(), x0, "re-running the backfill rewrote no rows");
    assert.deepEqual(await counts(db, [...preTables, "Company"]), { ...after, Company: 1 });

    // 6. Constraints: NOT NULL, FK to Company, code format CHECK, blob prefix CHECK, transitional default.
    await assert.rejects(db.$executeRawUnsafe(`UPDATE "Rig" SET "companyId" = NULL`), /23502/);
    await assert.rejects(db.$executeRawUnsafe(`UPDATE "Rig" SET "companyId" = 'cmp_missing'`), /23503/);
    for (const code of ["GeoFields", "ab", "12345", "-acme", "acme-", "acme--drilling", "acme_drilling", "a".repeat(33)]) {
      await assert.rejects(
        db.$executeRawUnsafe(`INSERT INTO "Company" (id, name, code, status, "blobPrefix", "updatedAt") VALUES ('cmp_bad', 'Bad', $1, 'PENDING_PAYMENT', 'c/cmp_bad/', now())`, code),
        /23514/, `code ${JSON.stringify(code)} must be rejected`);
    }
    await assert.rejects(db.$executeRawUnsafe(`INSERT INTO "Company" (id, name, code, status, "blobPrefix", "updatedAt") VALUES ('cmp_x', 'X', 'acme-drilling', 'PENDING_PAYMENT', 'c/other/', now())`), /23514/);
    await db.$executeRawUnsafe(`INSERT INTO "Company" (id, name, code, "blobPrefix", "updatedAt") VALUES ('cmp_acme', 'Acme', 'acme-drilling', 'c/cmp_acme/', now())`);
    assert.equal((await db.$queryRawUnsafe<Array<{ status: string }>>(`SELECT status::text AS status FROM "Company" WHERE id = 'cmp_acme'`))[0].status, "PENDING_PAYMENT", "new companies default to PENDING_PAYMENT");
    await assert.rejects(db.$executeRawUnsafe(`INSERT INTO "Company" (id, name, code, "blobPrefix", "updatedAt") VALUES ('cmp_acme2', 'Acme 2', 'acme-drilling', 'c/cmp_acme2/', now())`), /23505/);
    await assert.rejects(db.$executeRawUnsafe(`DELETE FROM "Company" WHERE id = $1`, C1), /23503/, "company #1 cannot be deleted while it owns rows");

    // 7. No drift between the migrated DB and schema.prisma, except the composite tenant FKs that
    //    Prisma cannot express (named cfk_*, see the composite FK migration).
    const drift = schemaDrift(scratch.url);
    const unexpected = drift.script.split("\n").filter((l) => l.trim() && !l.startsWith("--") && !/DROP CONSTRAINT "cfk_/.test(l));
    assert.deepEqual(unexpected, [], "schema.prisma matches the migrations:\n" + drift.script);

    console.log(`migration/backfill passed: ${tenantTables.length} tenant tables x 3 synthetic rows backfilled to ${C1}; idempotent re-run touched 0 rows; no drift`);
  } finally {
    await db.$disconnect();
    await scratch.drop();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
