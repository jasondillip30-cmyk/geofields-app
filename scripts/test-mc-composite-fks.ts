// Multi-company phase 1: composite tenant foreign keys (migration B2).
// 1) Coverage: every FK between two tenant tables has a cfk_* companion on ("companyId", fk) -> ("companyId", id).
//    Derived from the live catalog, so a new relation without a companion fails here.
// 2) Every one of them refuses a link to another company's parent (generic matrix over all relations).
// 3) Existing ON DELETE behaviour (CASCADE, SET NULL) still works next to the composite FKs.
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { assertMcTestDatabaseUrl, listForeignKeys, seedSyntheticRows } from "./lib/mc-test-db";

const A = "cmp_geofields";
const B = "cmp_mc_b";
const code = (e: unknown) => String((e as { meta?: { code?: string } })?.meta?.code ?? e);

async function main() {
  assertMcTestDatabaseUrl();
  const db = new PrismaClient();
  try {
    const all = await listForeignKeys(db);
    const tenantTables = new Set(all.filter((f) => f.refTable === "Company").map((f) => f.table));
    assert.equal(tenantTables.size, 48, "48 tenant tables (42 + UserInvite + JoinLink + DrillingSummary + CostVisibilitySetting + SafetyHoursWorked + InvoiceRequest) have the Company FK");
    const single = all.filter((f) => f.columns.length === 1 && f.columns[0] !== "companyId" && tenantTables.has(f.table) && tenantTables.has(f.refTable));
    const composite = all.filter((f) => f.columns.length === 2 && f.columns[0] === "companyId");
    const missing = single.filter((f) => !composite.some((c) => c.table === f.table && c.columns[1] === f.columns[0] && c.refTable === f.refTable && c.refColumns.join() === "companyId,id"));
    assert.deepEqual(missing.map((f) => `${f.table}.${f.columns[0]} -> ${f.refTable}`), [], "tenant FKs without a composite companion");
    assert.equal(composite.length, single.length, "no stray composite FKs");
    // FKs from tenant tables to global tables: only Company, Role and Account (the membership's person; spec 10 item 3).
    const toGlobal = all.filter((f) => tenantTables.has(f.table) && !tenantTables.has(f.refTable)).map((f) => f.refTable);
    assert.deepEqual([...new Set(toGlobal)].sort(), ["Account", "Company", "Role"]);

    // Two companies with a full synthetic graph each.
    assert.equal(await db.user.count(), 0, "start with an empty disposable database");
    await db.$executeRawUnsafe(`INSERT INTO "Company" (id, name, code, status, "blobPrefix", "updatedAt") VALUES ($1, 'MC Test B', 'mc-test-b', 'ACTIVE', 'c/' || $1 || '/', now())`, B);
    const a = await seedSyntheticRows(db, { companyId: A, prefix: "mca", skipTables: ["Role"] });
    const b = await seedSyntheticRows(db, { companyId: B, prefix: "mcb", skipTables: ["Role"] });

    // Generic matrix: point an A row at B's parent through each relation -> 23503; at A's own parent -> OK.
    let refused = 0;
    // DrillingSummary rows are locked by a BEFORE UPDATE trigger (no UPDATE at all). This matrix moves FKs with UPDATE, so that one table's user
    // trigger is off while it runs (the FK constraints stay on); the trigger is re-enabled and checked right after the loop.
    await db.$executeRawUnsafe(`ALTER TABLE "DrillingSummary" DISABLE TRIGGER USER`);
    for (const fk of single) {
      const childId = a.ids.get(fk.table)?.[0];
      const bParent = b.ids.get(fk.refTable)?.[1]; // row 2 avoids tripping composite uniques (e.g. planId+costDate) before the FK
      const aParent = a.ids.get(fk.refTable)?.[fk.table === fk.refTable ? 1 : 0];
      assert.ok(childId && bParent && aParent, `fixture rows for ${fk.table}.${fk.columns[0]}`);
      // Clear the other optional links so CHECK constraints such as "single operational link" do not fire first.
      const others = all.filter((f) => f.table === fk.table && f.columns.length === 1 && f.columns[0] !== fk.columns[0] && f.columns[0] !== "companyId");
      const nullable = new Set((await db.$queryRawUnsafe<Array<{ column_name: string }>>(
        `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND is_nullable = 'YES'`, fk.table)).map((r) => r.column_name));
      const clear = others.filter((o) => nullable.has(o.columns[0])).map((o) => `, "${o.columns[0]}" = NULL`).join("");
      const sql = `UPDATE "${fk.table}" SET "${fk.columns[0]}" = $1${clear} WHERE id = $2`;
      const uniqueCol = (await db.$queryRawUnsafe<unknown[]>(
        `SELECT 1 FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = i.indkey[0]
         WHERE i.indrelid = format('%I', $1::text)::regclass AND i.indisunique AND i.indnatts = 1 AND a.attname = $2`, fk.table, fk.columns[0])).length > 0;
      const isRefused = (e: unknown) => { if (code(e) !== "23503") console.error(String(e).slice(-300)); return code(e) === "23503"; };
      if (!uniqueCol) {
        await assert.rejects(db.$executeRawUnsafe(sql, bParent, childId), isRefused, `${fk.table}.${fk.columns[0]} must refuse company B's ${fk.refTable}`);
      } else {
        // Single-column unique (e.g. ProjectOperatingCostCorrection.expenseId): free B's slot inside a
        // transaction that is rolled back, so the unique check cannot fire before the FK.
        const ROLLBACK = new Error("rollback");
        await assert.rejects(db.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(`DELETE FROM "${fk.table}" WHERE "companyId" = $1 AND "${fk.columns[0]}" = $2`, B, bParent);
          await assert.rejects(tx.$executeRawUnsafe(sql, bParent, childId), isRefused, `${fk.table}.${fk.columns[0]} must refuse company B's ${fk.refTable}`);
          throw ROLLBACK;
        }), (e) => e === ROLLBACK);
      }
      refused++;
      assert.equal(await db.$executeRawUnsafe(sql, aParent, childId), 1, `${fk.table}.${fk.columns[0]} accepts its own company's ${fk.refTable}`);
    }
    await db.$executeRawUnsafe(`ALTER TABLE "DrillingSummary" ENABLE TRIGGER USER`);
    await assert.rejects(db.$executeRawUnsafe(`UPDATE "DrillingSummary" SET "metres" = 1`), /locked historical records/, "the lock is back on");
    // Insert path too: an A row created with a B parent.
    await assert.rejects(
      db.$executeRawUnsafe(`INSERT INTO "Project" (id, "companyId", name, "clientId", location, "startDate", "updatedAt") VALUES ('mc_x', $1, 'x', $2, 'x', now(), now())`, A, b.ids.get("Client")![0]),
      (e) => code(e) === "23503");
    // Moving a row to company B while its parents stay in A is refused as well.
    await assert.rejects(db.$executeRawUnsafe(`UPDATE "Project" SET "companyId" = $1 WHERE id = $2`, B, a.ids.get("Project")![0]), (e) => code(e) === "23503");

    // ON DELETE still works: CASCADE (thread -> messages) and SET NULL (rig -> workshop update).
    const thread = a.ids.get("CopilotChatThread")![0];
    await db.$executeRawUnsafe(`DELETE FROM "CopilotChatThread" WHERE id = $1`, thread);
    assert.equal(Number((await db.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "CopilotChatMessage" WHERE "threadId" = $1`, thread))[0].n), 0, "cascade still deletes children");
    const user = a.ids.get("User")![0];
    await db.$executeRawUnsafe(`INSERT INTO "Rig" (id, "companyId", "rigCode", model, "serialNumber", "updatedAt") VALUES ('mc_rig_del', $1, 'MC-DEL', 'm', 'MC-DEL-SN', now())`, A);
    await db.$executeRawUnsafe(`INSERT INTO "WorkshopDailyUpdate" (id, "companyId", "authorId", "rigId", "workDate", "workDone") VALUES ('mc_wdu_del', $1, $2, 'mc_rig_del', now(), 's')`, A, user);
    await db.$executeRawUnsafe(`DELETE FROM "Rig" WHERE id = 'mc_rig_del'`);
    const wdu = await db.$queryRawUnsafe<Array<{ rigId: string | null; companyId: string }>>(`SELECT "rigId", "companyId" FROM "WorkshopDailyUpdate" WHERE id = 'mc_wdu_del'`);
    assert.deepEqual(wdu, [{ rigId: null, companyId: A }], "SET NULL still clears the link and keeps the company");

    console.log(`composite FK test passed: ${composite.length} composite tenant FKs cover all ${single.length} tenant relations; ${refused} cross-company links refused; cascade and set-null intact`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
