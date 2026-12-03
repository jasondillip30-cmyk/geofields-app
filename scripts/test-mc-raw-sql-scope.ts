// Sentinel F4: the hand-written SQL (row locks included) only touches the current company's rows.
// 1) Static: arch:guard's raw-SQL rule passes on src/ and catches unfiltered / unsafe SQL.
// 2) DB: as company B, the lock helpers cannot see or lock company A's rows; as A they do lock them.
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { Prisma, PrismaClient } from "@prisma/client";

import { TenantScopeError, runAsCompany } from "../src/lib/db/company-context";
import { executeScoped, rawScoped } from "../src/lib/db/raw-scoped";
import { prisma as scopedPrisma } from "../src/lib/prisma";
import { EmployeeAccessError, lockEmployeeAccess } from "../src/lib/employee-reviewer-access";
import { lockInventoryStock } from "../src/lib/inventory-stock-lock";
import { ProjectClosedForDrillingError, assertActiveProjectForDrilling } from "../src/lib/project-drilling-guard";
import { OperatingCostError, changeProjectOperatingCosts } from "../src/lib/project-operating-costs";
import type { ScopedTransactionClient } from "../src/lib/db/scoped-prisma";
import { assertMcTestDatabaseUrl, seedSyntheticRows } from "./lib/mc-test-db";
import { checkRepoRawSql, findRawSqlViolations } from "./lib/raw-sql-guard";

// The lock helpers take the scoped tx type; this test drives them on the base client's tx inside
// runAsCompany (their own SQL carries the company filter, which is what is being tested).
const asScopedTx = (tx: unknown) => tx as ScopedTransactionClient;

const A = "cmp_geofields";
const B = "cmp_mc_b";

async function main() {
  // --- static
  assert.deepEqual(checkRepoRawSql(), [], "every raw SQL query in src/ is company-filtered");
  // Phase 2: no direct raw SQL in src/ at all (a hand-written "companyId" filter is no longer enough).
  const v = findRawSqlViolations([
    { file: "src/lib/a.ts", text: 'await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${id} FOR UPDATE`;' },
    { file: "src/lib/b.ts", text: 'await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "User" WHERE "companyId" = ${c}`;' },
    { file: "src/lib/c.ts", text: "// tenant-safe: reads the server clock only\nawait prisma.$queryRaw`SELECT now()`;" },
    { file: "src/lib/d.ts", text: "await prisma.$executeRawUnsafe(sql);" },
    { file: "src/lib/e.ts", text: "await prisma.$executeRaw(Prisma.sql`DELETE FROM \"X\"`);" },
    { file: "src/lib/f.ts", text: 'const t = Prisma.raw(name);' },
    { file: "src/lib/g.ts", text: 'await rawScoped(tx, "lock", (company) => Prisma.sql`SELECT id FROM "Project" WHERE id = ${id} AND ${company()}`);' },
    { file: "src/lib/db/raw-scoped.ts", text: "return db.$queryRaw(Prisma.raw(x));" }
  ]);
  assert.deepEqual(v.map((m) => m.split(":")[0]), ["src/lib/a.ts", "src/lib/b.ts", "src/lib/c.ts", "src/lib/d.ts", "src/lib/e.ts", "src/lib/f.ts"], v.join("\n"));
  assert.match(v[0], /use rawScoped/);
  assert.match(v[5], /Prisma\.raw is not allowed/);

  // --- DB
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  const other = new PrismaClient();
  try {
    assert.equal(await base.user.count(), 0, "start with an empty disposable database");
    await base.$executeRawUnsafe(`INSERT INTO "Company" (id, name, code, status, "blobPrefix", "updatedAt") VALUES ($1, 'MC Test B', 'mc-test-b', 'ACTIVE', 'c/' || $1 || '/', now())`, B);
    const a = await seedSyntheticRows(base, { companyId: A, prefix: "mca", skipTables: ["Role"] });
    const aItem = a.ids.get("InventoryItem")![0];
    const aProject = a.ids.get("Project")![0];
    await base.project.update({ where: { id: aProject }, data: { status: "ACTIVE", endDate: null, closedAt: null } });
    const admin = await base.user.create({ data: { companyId: A, email: "mc-raw-admin@example.invalid", fullName: "MC admin", passwordHash: "synthetic", role: "ADMIN" } });

    // Is A's item row locked right now? (probe from a second connection with NOWAIT)
    const itemLocked = async () => {
      try { await other.$transaction(async (tx) => { await tx.$queryRawUnsafe(`SELECT id FROM "InventoryItem" WHERE id = $1 FOR UPDATE NOWAIT`, aItem); }); return false; }
      catch (error) { if (/55P03|could not obtain lock/.test(String(error))) return true; throw error; }
    };
    const lockAs = (companyId: string) => runAsCompany(companyId, () => base.$transaction(async (tx) => {
      await lockInventoryStock(asScopedTx(tx), [aItem]);
      return itemLocked();
    }));
    assert.equal(await lockAs(A), true, "as A, A's item is locked");
    assert.equal(await lockAs(B), false, "as B, A's item is NOT locked");

    await runAsCompany(B, async () => {
      await assert.rejects(base.$transaction((tx) => assertActiveProjectForDrilling(asScopedTx(tx), aProject)), ProjectClosedForDrillingError, "B cannot see A's project");
      await assert.rejects(base.$transaction((tx) => lockEmployeeAccess(asScopedTx(tx), admin.id)), (e) => e instanceof EmployeeAccessError && e.status === 403, "B cannot load A's user");
      await assert.rejects(
        changeProjectOperatingCosts(aProject, { userId: admin.id, email: admin.email, name: admin.fullName, role: "ADMIN" } as never, {}),
        (e) => e instanceof OperatingCostError && e.status === 404, "B cannot lock A's project for operating costs");
    });
    await runAsCompany(A, async () => {
      await base.$transaction((tx) => assertActiveProjectForDrilling(asScopedTx(tx), aProject));
      const { actor } = await base.$transaction((tx) => lockEmployeeAccess(asScopedTx(tx), admin.id));
      assert.equal(actor.id, admin.id);
    });
    // runAsCompany starts a returned (lazy) Prisma query inside the company context.
    assert.equal(await runAsCompany(A, () => scopedPrisma.project.count({ where: { id: aProject } })), 1);
    assert.equal(await runAsCompany(B, () => scopedPrisma.project.count({ where: { id: aProject } })), 0);
    // rawScoped: the helper supplies the company; a query without ${company()} never runs.
    const projectsAs = (companyId: string) => runAsCompany(companyId, () =>
      rawScoped<Array<{ id: string }>>(scopedPrisma, "test", (company) => Prisma.sql`SELECT p.id FROM "Project" p WHERE p.id = ${aProject} AND ${company("p")}`));
    assert.deepEqual((await projectsAs(A)).map((r) => r.id), [aProject]);
    assert.deepEqual(await projectsAs(B), [], "as B, A's project is invisible through rawScoped");
    await runAsCompany(A, async () => {
      await assert.rejects(rawScoped(scopedPrisma, "no filter", () => Prisma.sql`SELECT id FROM "Project"`), TenantScopeError);
      await assert.rejects(rawScoped(scopedPrisma, "unused filter", (company) => { company(); return Prisma.sql`SELECT id FROM "Project"`; }), TenantScopeError);
      await assert.rejects(rawScoped(scopedPrisma, "bad alias", (company) => Prisma.sql`SELECT 1 FROM "Project" WHERE ${company('p" OR 1=1 --')}`), TenantScopeError);
      await assert.rejects(rawScoped(scopedPrisma, "not sql", () => "SELECT 1" as unknown as Prisma.Sql), TenantScopeError);
      // A hand-written filter naming another company is refused by the scoped client too.
      await assert.rejects(scopedPrisma.$queryRaw`SELECT id FROM "Project" WHERE "companyId" = ${B}`, TenantScopeError);
      assert.equal(await executeScoped(scopedPrisma, "touch", (company) => Prisma.sql`UPDATE "Project" SET "updatedAt" = "updatedAt" WHERE id = ${aProject} AND ${company()}`), 1);
    });
    await runAsCompany(B, async () => {
      assert.equal(await executeScoped(scopedPrisma, "touch", (company) => Prisma.sql`UPDATE "Project" SET "updatedAt" = "updatedAt" WHERE id = ${aProject} AND ${company()}`), 0, "B cannot update A's row");
    });
    await assert.rejects(rawScoped(scopedPrisma, "no context", (company) => Prisma.sql`SELECT 1 WHERE ${company()}`), TenantScopeError, "no company context");
    console.log("raw SQL scope passed: static rule clean on src/ (rawScoped only) and catches violations; rawScoped supplies and enforces the company filter; locks and lookups stay inside the current company");
  } finally {
    await base.$disconnect();
    await other.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
