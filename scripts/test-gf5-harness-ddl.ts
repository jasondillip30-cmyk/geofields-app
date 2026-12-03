// Sentinel phase-2 F8: the GF-5/GF-7 route-test harnesses no longer hand tests the unscoped Prisma client
// (`rawDb`); they offer ddl(), which runs CREATE / DROP / ALTER statements only. Disposable local Postgres only.
import assert from "node:assert/strict";
import { openGf5TestDb } from "./lib/gf5-route-test-harness";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

async function main() {
  const harness = await openGf5TestDb();
  const { prisma, ddl } = harness;
  try {
    assert.equal("rawDb" in harness, false, "the harness hands out no raw client");
    await ddl(`CREATE TABLE gf5_ddl_probe (id int)`);
    await ddl(`ALTER TABLE gf5_ddl_probe RENAME TO gf5_ddl_probe2`);
    await ddl(`DROP TABLE gf5_ddl_probe2`);
    for (const stmt of [`DELETE FROM "User"`, `UPDATE "User" SET role = 'ADMIN'`, `SELECT 1`, `INSERT INTO "Client" (id) VALUES ('x')`, `  truncate "User"`]) {
      await assert.rejects(ddl(stmt), /DDL|CREATE \/ DROP \/ ALTER/, stmt);
    }
    console.log("harness ddl passed: CREATE/ALTER/DROP run; data statements are refused; no raw client is returned");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
