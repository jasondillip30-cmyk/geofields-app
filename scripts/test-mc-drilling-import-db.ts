// Wave 2 item 3 (historical drilling summaries) on a real Postgres, SYNTHETIC data only. The new migration is applied ON TOP of the contract step
// (100300/100500, no companyId default): rolled back, then re-applied after the contract tree, and re-applied again (idempotent). Then: table
// rules (locked, billable 0, tenant FKs), Admin-only actor, insert-only, company scoping, same-transaction audit, idempotent re-run, all-or-nothing
// rollback, per-company advisory lock under concurrency, billing/rig/project tables untouched, and the CLI end to end with no customer text in its output.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

import { runAsCompany } from "../src/lib/db/company-context";
import { createScopedPrisma } from "../src/lib/db/scoped-prisma";
import { replaceSignOff, SignOffMismatchError } from "./lib/replace/audited-replace";
import { ActorRefusedError, applyDrillSheet, DrillPlanBlockedError, dryRunDrillSheet, resolveAdminActor } from "./lib/drilling-import/apply";
import { parseDrillCsv, renderDrillCsv } from "./lib/drilling-import/review-sheet";
import type { DrillRow, DrillSheet } from "./lib/drilling-import/types";
import { buildXlsx } from "./lib/seed-master/xlsx-fixture";
import { applyContractTree, CONTRACT_CFK_WHERE, EXPECTED_CFK_COUNT } from "./lib/contract-migrations";
import { deleteRestrictedResponse } from "../src/lib/db/delete-restricted";
import { assertMcTestDatabaseUrl, createScratchDb, executeSqlFile, migrateDeploy } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const B = "cmp_drill_b";
const MIG = "20261204120000_wave2_drilling_summary_expand";
const MIG2 = "20261204140000_wave2_audited_replace";
const MIG3 = "20261204150000_wave2_billing_feed";
const R = (o: Partial<DrillRow>): DrillRow => ({ row: "d0001", source: "f:s#r6", date: "2021-01-01", project: "Pit One", client: "", rig: "", hole: "DH-1", plod: "", fromM: "0", toM: "10", metres: "10", hours: "5", packMove: "", area: "", action: "add", status: "ready", notes: "", ...o });
const sheet = (rows: DrillRow[], company = "geofields"): DrillSheet => ({ company, rows });

async function main() {
  assertMcTestDatabaseUrl();
  const scratch = await createScratchDb("drill");
  let base: PrismaClient | null = null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "drill-import-"));
  try {
    migrateDeploy(scratch.url);
    applyContractTree(scratch.url);
    base = new PrismaClient({ datasourceUrl: scratch.url });
    const q = <T>(sql: string) => base!.$queryRawUnsafe<T[]>(sql);
    const n = async (sql: string) => Number((await q<{ n: bigint }>(sql))[0].n);

    // ---- the migration on top of the contract step: roll it back, re-apply it, re-apply again ----
    assert.equal(await n(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'companyId' AND column_default IS NOT NULL`), 0, "contract step applied: no companyId default anywhere");
    executeSqlFile(scratch.url, `prisma/rollback/${MIG}.down.sql`);
    assert.equal(await n(`SELECT count(*) AS n FROM information_schema.tables WHERE table_name = 'DrillingSummary'`), 0, "rollback drops the table");
    assert.equal(await n(`SELECT count(*) AS n FROM pg_constraint WHERE conname LIKE 'cfk\\_%'`), 107, "back to the 106 contract-step cfk rows + SafetyHoursWorked_projectId (a later expand migration, already applied)");
    executeSqlFile(scratch.url, `prisma/rollback/${MIG}.down.sql`); // safe to re-run
    executeSqlFile(scratch.url, `prisma/migrations/${MIG}/migration.sql`);
    const snapshot = async () => JSON.stringify([
      await q(`SELECT conname, convalidated FROM pg_constraint WHERE conrelid = '"DrillingSummary"'::regclass ORDER BY 1`),
      await q(`SELECT indexname FROM pg_indexes WHERE tablename = 'DrillingSummary' ORDER BY 1`),
      await q(`SELECT tgname FROM pg_trigger WHERE tgrelid = '"DrillingSummary"'::regclass AND NOT tgisinternal ORDER BY 1`)
    ]);
    const snap1 = await snapshot();
    executeSqlFile(scratch.url, `prisma/migrations/${MIG}/migration.sql`);
    assert.equal(await snapshot(), snap1, "applying the migration twice changes nothing");
    assert.equal(await n(`SELECT count(*) AS n FROM pg_constraint WHERE conname LIKE 'cfk\\_%'`), 109, "106 + cfk_SafetyHoursWorked_projectId + cfk_DrillingSummary_projectId and _rigId");
    assert.equal(await n(`SELECT count(*) AS n FROM pg_constraint WHERE conname LIKE 'cfk\\_DrillingSummary\\_%' AND convalidated`), 2);
    assert.equal(await n(`SELECT count(*) AS n FROM information_schema.columns WHERE table_name = 'DrillingSummary' AND column_name = 'companyId' AND column_default IS NULL AND is_nullable = 'NO'`), 1, "companyId is NOT NULL with no default");
    assert.equal(await n(`SELECT count(*) AS n FROM pg_constraint WHERE ${CONTRACT_CFK_WHERE}`), EXPECTED_CFK_COUNT, "G1 still counts 106 after the expand migration");
    // Sentinel SF1: exclude by owning table, not by constraint name. A spoof name on Project must still be counted; a cfk_* on DrillingSummary must not, whatever it is called.
    await base.$executeRawUnsafe(`ALTER TABLE "Project" ADD CONSTRAINT "cfk_DrillingSummary_spoof" CHECK (true)`);
    assert.equal(await n(`SELECT count(*) AS n FROM pg_constraint WHERE ${CONTRACT_CFK_WHERE}`), EXPECTED_CFK_COUNT + 1, "a spoof cfk_DrillingSummary_* name on a contract-step table is still counted");
    await base.$executeRawUnsafe(`ALTER TABLE "DrillingSummary" ADD CONSTRAINT "cfk_orphan_extra" CHECK (true)`);
    assert.equal(await n(`SELECT count(*) AS n FROM pg_constraint WHERE ${CONTRACT_CFK_WHERE}`), EXPECTED_CFK_COUNT + 1, "a cfk_* on DrillingSummary is excluded whatever it is called");
    await base.$executeRawUnsafe(`ALTER TABLE "Project" DROP CONSTRAINT "cfk_DrillingSummary_spoof"`);
    await base.$executeRawUnsafe(`ALTER TABLE "DrillingSummary" DROP CONSTRAINT "cfk_orphan_extra"`);
    assert.equal(await n(`SELECT count(*) AS n FROM pg_constraint WHERE ${CONTRACT_CFK_WHERE}`), EXPECTED_CFK_COUNT);

    // ---- dec4 §3 audited-replace migration: additive (function body only), rollback restores refuse-always, idempotent ----
    const fnBody = async () => (await q<{ src: string }>(`SELECT prosrc AS src FROM pg_proc WHERE proname = 'DrillingSummary_refuse_update'`))[0].src;
    assert.doesNotMatch(await fnBody(), /audited_replace/, "the expand re-apply above put the refuse-always body back");
    executeSqlFile(scratch.url, `prisma/migrations/${MIG2}/migration.sql`);
    assert.match(await fnBody(), /audited_replace/);
    const snap2 = await snapshot();
    assert.equal(snap2, snap1.replace('{"tgname":"DrillingSummary_no_truncate"}', '{"tgname":"DrillingSummary_no_delete"},{"tgname":"DrillingSummary_no_truncate"}'), "no constraint or index changed; one new trigger: the BEFORE DELETE guard");
    // Sentinel 4: pinned search_path, SECURITY INVOKER, on all three functions.
    const fnConf = await q<{ proname: string; conf: string | null; secdef: boolean }>(`SELECT proname, array_to_string(proconfig, ',') AS conf, prosecdef AS secdef FROM pg_proc WHERE proname IN ('DrillingSummary_refuse_update', 'DrillingSummary_refuse_delete', 'DrillingSummary_audit_batch') ORDER BY 1`);
    assert.deepEqual(fnConf.map((f) => [f.proname, f.conf, f.secdef]), [
      ["DrillingSummary_audit_batch", "search_path=public, pg_temp", false], ["DrillingSummary_refuse_delete", "search_path=public, pg_temp", false], ["DrillingSummary_refuse_update", "search_path=public, pg_temp", false]
    ]);
    assert.match(await fnBody(), /public\."AuditLog"/, "the audit table is schema-qualified");
    executeSqlFile(scratch.url, `prisma/rollback/${MIG2}.down.sql`);
    assert.doesNotMatch(await fnBody(), /audited_replace/, "rollback restores the refuse-always lock");
    assert.equal(await snapshot(), snap1, "rollback removes the DELETE guard");
    executeSqlFile(scratch.url, `prisma/rollback/${MIG2}.down.sql`); // safe to re-run
    executeSqlFile(scratch.url, `prisma/migrations/${MIG2}/migration.sql`);
    executeSqlFile(scratch.url, `prisma/migrations/${MIG2}/migration.sql`);
    assert.match(await fnBody(), /audited_replace/);
    assert.equal(await snapshot(), snap2);
    assert.equal(await n(`SELECT count(*) AS n FROM pg_constraint WHERE ${CONTRACT_CFK_WHERE}`), EXPECTED_CFK_COUNT, "G1 still 106");

    // ---- dec4 §2 billing-feed migration: additive, rollback restores the 140000 state, idempotent ----
    const rateCols = () => n(`SELECT count(*) AS n FROM information_schema.columns WHERE table_name = 'ProjectBillingRateItem' AND column_name IN ('effectiveFrom','effectiveTo','originalAmount','originalCurrency','fxRate','fxRateDate','fxSource')`);
    executeSqlFile(scratch.url, `prisma/migrations/${MIG3}/migration.sql`);
    const snap3 = await snapshot();
    const [c2, ix2, tg2] = JSON.parse(snap2) as Array<Array<Record<string, unknown>>>;
    const [c3, ix3, tg3] = JSON.parse(snap3) as Array<Array<Record<string, unknown>>>;
    const conNames = (c: Array<Record<string, unknown>>) => c.map((x) => String(x.conname));
    assert.deepEqual(conNames(c3).sort(), [...conNames(c2).filter((x) => x !== "DrillingSummary_entry_check"), "DrillingSummary_billing_check"].sort(), "billing_check replaces entry_check");
    assert.ok(c3.every((x) => x.convalidated === true));
    assert.deepEqual([ix3, tg3], [ix2, tg2], "no index or trigger changed");
    assert.equal(await rateCols(), 7);
    assert.match(await fnBody(), /locked once computed/);
    assert.deepEqual((await q<{ conf: string; secdef: boolean }>(`SELECT array_to_string(proconfig, ',') AS conf, prosecdef AS secdef FROM pg_proc WHERE proname = 'DrillingSummary_refuse_update'`)).map((f) => [f.conf, f.secdef]), [["search_path=public, pg_temp", false]]);
    executeSqlFile(scratch.url, `prisma/rollback/${MIG3}.down.sql`);
    assert.equal(await snapshot(), snap2, "rollback: entry_check back, billing_check gone");
    assert.equal(await rateCols(), 0);
    assert.doesNotMatch(await fnBody(), /locked once computed/);
    assert.match(await fnBody(), /audited_replace/, "rollback keeps the 140000 audited path");
    executeSqlFile(scratch.url, `prisma/rollback/${MIG3}.down.sql`); // safe to re-run
    executeSqlFile(scratch.url, `prisma/migrations/${MIG3}/migration.sql`);
    executeSqlFile(scratch.url, `prisma/migrations/${MIG3}/migration.sql`);
    assert.equal(await snapshot(), snap3);
    assert.equal(await rateCols(), 7);

    const db = createScopedPrisma(base);
    const fx = memberFixtures(base);
    const companyA = (await base.company.findUniqueOrThrow({ where: { id: COMPANY_A } })).code;
    await fx.company(B, "Drill B");
    const adminA = await fx.member(COMPANY_A, "drill-admin-a", "ADMIN");
    await fx.member(COMPANY_A, "drill-manager-a", "MANAGER");
    const adminB = await fx.member(B, "drill-admin-b", "ADMIN");
    const asA = <T>(fn: () => Promise<T>) => runAsCompany(COMPANY_A, fn);

    // ---- Admin-only actor ----
    const actor = await asA(() => resolveAdminActor(db, "DRILL-ADMIN-A@example.invalid"));
    assert.deepEqual([actor.id, actor.role], [adminA.id, "ADMIN"]);
    for (const email of ["drill-manager-a@example.invalid", "drill-admin-b@example.invalid", "nobody@example.invalid"]) await assert.rejects(asA(() => resolveAdminActor(db, email)), ActorRefusedError, email);

    // F-FX1: --actor is an exact address; `_` and `%` are not wildcards (the old case-insensitive lookup was ILIKE).
    for (const email of ["drill_admin_a@example.invalid", "drill-admin-a%@example.invalid", "%@example.invalid"]) await assert.rejects(asA(() => resolveAdminActor(db, email)), ActorRefusedError, `wildcard-looking actor ${email}`);

    // ---- fixtures: two clients and three projects in A (two named "Twin Pit"), a rig in A; a project and a rig in B ----
    const cx = await asA(() => db.client.create({ data: { name: "Cli Test Co" } }));
    const cy = await asA(() => db.client.create({ data: { name: "Other Test Co" } }));
    const mk = (clientId: string, name: string) => db.project.create({ data: { clientId, name, location: "L", startDate: new Date("2020-01-01") } });
    const p1 = await asA(() => mk(cx.id, "Pit One"));
    const t1 = await asA(() => mk(cx.id, "Twin Pit"));
    const t2 = await asA(() => mk(cy.id, "Twin Pit"));
    const cli = await asA(() => mk(cx.id, "Cli Pit"));
    const rigA = await asA(() => db.rig.create({ data: { rigCode: "DRILL-RIG-1", model: "m", serialNumber: "s1" } }));
    const pB = await runAsCompany(B, async () => { const c = await db.client.create({ data: { name: "B Co" } }); await db.rig.create({ data: { rigCode: "DRILL-RIG-B", model: "m", serialNumber: "sb" } }); return mk(c.id, "B Pit"); });
    const rigB = await base.rig.findFirstOrThrow({ where: { companyId: B } });

    const other = async () => ({
      rigs: await base!.rig.count(), projects: await base!.project.count(), clients: await base!.client.count(), revenue: await base!.revenue.count(),
      invoices: await base!.projectInvoice.count(), drillReports: await base!.drillReport.count(), expenses: await base!.expense.count(), audits: await base!.auditLog.count()
    });
    const total = () => base!.drillingSummary.count();

    // ---- table rules (as the base client, bypassing the importer) ----
    const raw = (o: Record<string, unknown> = {}) => ({ companyId: COMPANY_A, projectId: p1.id, workDate: new Date("2021-05-01"), importBatchId: "t", sourceRef: "t", naturalKey: "k" + Math.random().toString(36).slice(2), ...o });
    const t = await base.drillingSummary.create({ data: raw({ metres: "5", rigId: rigA.id }) as never });
    assert.deepEqual([t.entrySource, t.billableAmount.toString()], ["IMPORT", "0"], "defaults: imported, billable 0");
    await assert.rejects(base.drillingSummary.create({ data: raw({ entrySource: "MANUAL" }) as never }), /billing_check/);
    await assert.rejects(base.drillingSummary.create({ data: raw({ billableAmount: "1" }) as never }), /billing_check/, "an amount needs a basis");
    await assert.rejects(base.drillingSummary.create({ data: raw({ billableAmount: "-1", billableBasis: "LINES" }) as never }), /billing_check/, "never negative");
    await assert.rejects(base.drillingSummary.create({ data: raw({ billableBasis: "INVOICE" }) as never }), /billing_check/, "known bases only");
    await assert.rejects(base.drillingSummary.create({ data: raw({ metres: "-1" }) as never }), /numbers_check/);
    await assert.rejects(base.drillingSummary.create({ data: raw({ fromMeter: "10", toMeter: "5" }) as never }), /numbers_check/);
    await assert.rejects(base.drillingSummary.create({ data: raw({ projectId: pB.id }) as never }), /cfk_DrillingSummary_projectId/, "another company's project is refused by the composite FK");
    await assert.rejects(base.drillingSummary.create({ data: raw({ rigId: rigB.id }) as never }), /cfk_DrillingSummary_rigId/, "another company's rig is refused");
    await assert.rejects(base.drillingSummary.update({ where: { id: t.id }, data: { metres: "6" } }), /locked historical records/, "locked: no UPDATE");
    await assert.rejects(base.$executeRawUnsafe(`TRUNCATE "DrillingSummary"`), /cannot be truncated/, "BEFORE TRUNCATE guard");
    // dec4 §3: the only way through the UPDATE lock is the audited path. The GUC alone is not enough; a replace audit entry for THIS row written in
    // THIS transaction is required; the match key and lock fields never change; and the GUC ends with its transaction.
    const openPath = (tx: { $executeRawUnsafe: (sql: string) => Promise<number> }) => tx.$executeRawUnsafe(`SELECT set_config('geofields.audited_replace', 'test', true)`);
    const auditFor = (dbx: { auditLog: { create: (a: never) => Promise<unknown> } }, id: string, batch = "test") => dbx.auditLog.create({ data: { companyId: COMPANY_A, module: "t", entityType: "drilling-summary", entityId: id, action: "replace", afterValueJson: JSON.stringify({ batch }) } } as never);
    await assert.rejects(base.$transaction(async (tx) => { await openPath(tx); await tx.drillingSummary.update({ where: { id: t.id }, data: { metres: "6" } }); }), /no replace audit entry/, "GUC without an audit entry");
    await assert.rejects(base.$transaction(async (tx) => { await auditFor(tx, t.id); await tx.drillingSummary.update({ where: { id: t.id }, data: { metres: "6" } }); }), /locked historical records/, "audit entry without the GUC");
    await assert.rejects(base.$transaction(async (tx) => { await openPath(tx); await auditFor(tx, "some-other-row"); await tx.drillingSummary.update({ where: { id: t.id }, data: { metres: "6" } }); }), /no replace audit entry/, "an audit entry for another row");
    // Sentinel 2: the entry must name the same batch as the GUC; a malformed afterValueJson does not break the check.
    await assert.rejects(base.$transaction(async (tx) => { await openPath(tx); await auditFor(tx, t.id, "another-batch"); await tx.drillingSummary.update({ where: { id: t.id }, data: { metres: "6" } }); }), /no replace audit entry/, "an audit entry for another batch");
    await assert.rejects(base.$transaction(async (tx) => { await openPath(tx); await tx.auditLog.create({ data: { companyId: COMPANY_A, module: "t", entityType: "drilling-summary", entityId: t.id, action: "replace", afterValueJson: "{not json" } } as never); await tx.drillingSummary.update({ where: { id: t.id }, data: { metres: "6" } }); }), /no replace audit entry/, "a malformed audit entry is ignored, not an error");
    await auditFor(base, t.id);
    await assert.rejects(base.$transaction(async (tx) => { await openPath(tx); await tx.drillingSummary.update({ where: { id: t.id }, data: { metres: "6" } }); }), /no replace audit entry/, "an audit entry from an earlier transaction");
    for (const data of [{ workDate: new Date("2021-05-02") }, { projectId: cli.id }, { holeNumber: "X" }, { importBatchId: "other" }, { sourceRef: "other" }, { entrySource: "MANUAL" }]) {
      await assert.rejects(base.$transaction(async (tx) => { await openPath(tx); await auditFor(tx, t.id); await tx.drillingSummary.update({ where: { id: t.id }, data: data as never }); }), /only the mapped fields|billing_check/, `key/lock field ${Object.keys(data)[0]}`);
    }
    await base.$transaction(async (tx) => { await openPath(tx); await auditFor(tx, t.id); await tx.drillingSummary.update({ where: { id: t.id }, data: { metres: "6" } }); });
    assert.equal((await base.drillingSummary.findUniqueOrThrow({ where: { id: t.id } })).metres!.toString(), "6", "GUC + same-transaction audit entry + mapped field: allowed");
    await assert.rejects(base.drillingSummary.update({ where: { id: t.id }, data: { metres: "7" } }), /locked historical records/, "the GUC did not outlive its transaction");
    // dec4 §2 compute once: an unpriced row may be priced; a priced row keeps its amount unless a measured field changes in the same update.
    const audited = (data: Record<string, unknown>) => base!.$transaction(async (tx) => { await openPath(tx); await auditFor(tx, t.id); await tx.drillingSummary.update({ where: { id: t.id }, data: data as never }); });
    await audited({ billableAmount: "50", billableBasis: "PER_METER" });
    await assert.rejects(audited({ billableAmount: "60" }), /locked once computed/, "a priced amount alone never changes");
    await assert.rejects(audited({ billableBasis: "LINES" }), /locked once computed/);
    await assert.rejects(audited({ billableAmount: "60", areaLocation: "Z" }), /locked once computed/, "a text-only correction does not re-price");
    await audited({ billableAmount: "60", metres: "7" });
    assert.deepEqual([(await base.drillingSummary.findUniqueOrThrow({ where: { id: t.id } })).billableAmount.toString()], ["60"], "a corrected measurement re-prices");
    await assert.rejects(base.drillingSummary.update({ where: { id: t.id }, data: { billableAmount: "1" } }), /locked historical records/, "outside the path: locked");
    await assert.rejects(base.$executeRawUnsafe(`TRUNCATE "DrillingSummary"`), /cannot be truncated/, "TRUNCATE still refused");
    const delProj = await base.project.delete({ where: { id: p1.id } }).then(() => null, (e) => e);
    assert.ok(delProj && delProj.code === "P2003", "deleting a project that has summaries is a foreign-key refuse");
    const proj409 = deleteRestrictedResponse("project", delProj);
    assert.equal(proj409?.status, 409);
    assert.match(await proj409!.json().then((b: { message: string }) => b.message), /drilling summaries/);
    assert.ok(await base.project.findUnique({ where: { id: p1.id } }), "the project is still there");
    const delRig = await base.rig.delete({ where: { id: rigA.id } }).then(() => null, (e) => e);
    assert.ok(delRig && delRig.code === "P2003");
    const rig409 = deleteRestrictedResponse("rig", delRig);
    assert.equal(rig409?.status, 409);
    assert.match(await rig409!.json().then((b: { message: string }) => b.message), /drilling summaries/);
    await assert.rejects(base.drillingSummary.create({ data: { ...raw(), companyId: undefined } as never }));
    await assert.rejects(base.drillingSummary.create({ data: raw({ naturalKey: t.naturalKey }) as never }), /Unique constraint/, "one natural key per project");
    // Scout I-1: no row-level DELETE either (the project/rig 409 above is a RESTRICT foreign-key refusal, not a delete of summary rows).
    await assert.rejects(base.drillingSummary.delete({ where: { id: t.id } }), /cannot be deleted/, "BEFORE DELETE guard");
    await assert.rejects(base.$executeRawUnsafe(`DELETE FROM "DrillingSummary"`), /cannot be deleted/);
    // test clean-up only (superuser on a scratch DB): lift the guard for one statement
    await base.$executeRawUnsafe(`ALTER TABLE "DrillingSummary" DISABLE TRIGGER "DrillingSummary_no_delete"`);
    await base.drillingSummary.delete({ where: { id: t.id } });
    await base.$executeRawUnsafe(`ALTER TABLE "DrillingSummary" ENABLE TRIGGER "DrillingSummary_no_delete"`);
    assert.equal(await total(), 0);

    // ---- dry run writes nothing; project / client / rig linking ----
    const before = await other();
    const rows = [
      R({ row: "d0001" }),
      R({ row: "d0002", hole: "DH-2", rig: "drill-rig-1", plod: "P-9", area: "North" }),
      R({ row: "d0003", project: "Twin Pit", client: "Other Test Co", hole: "DH-3" }),
      R({ row: "d0004", project: "Twin Pit", client: "Cli Test Co", hole: "DH-3" }),
      R({ row: "d0005", hole: "DH-1" }), // same as d0001 in the sheet
      R({ row: "d0006", action: "skip" }), R({ row: "d0007", action: "hold" })
    ];
    const dry = await asA(() => dryRunDrillSheet(db, sheet(rows)));
    assert.deepEqual(dry.errors, []);
    assert.deepEqual([dry.toAdd.length, dry.duplicates.length, dry.skipped.length, dry.held.length], [4, 1, 1, 1]);
    assert.equal(await total(), 0, "dry run wrote nothing");
    assert.deepEqual(await other(), before);
    // unknown or foreign names fail; company B's project and rig are invisible from A
    const foreign = await asA(() => dryRunDrillSheet(db, sheet([R({ project: "B Pit" }), R({ row: "d0002", rig: "DRILL-RIG-B" }), R({ row: "d0003", project: "Twin Pit" })])));
    assert.deepEqual(foreign.errors.map((e) => e.message.slice(0, 20)), ["project not found in", "rig code not found i", "more than one projec"]);

    // ---- cross-company: a context for another company refuses the write ----
    await assert.rejects(asA(() => applyDrillSheet(db, sheet(rows), { companyId: B, actor, sheetSha256: "0".repeat(64) })));
    assert.equal(await total(), 0);

    // ---- apply ----
    const NOW = new Date("2026-12-04T12:00:00Z");
    const res = await asA(() => applyDrillSheet(db, sheet(rows), { companyId: COMPANY_A, actor, sheetSha256: "a".repeat(64), now: NOW }));
    assert.equal(res.created.length, 4);
    assert.equal(res.batchId, "drl-aaaaaaaaaaaa");
    const stored = await base.drillingSummary.findMany({ orderBy: { naturalKey: "asc" } });
    assert.equal(stored.length, 4);
    assert.ok(stored.every((s) => s.companyId === COMPANY_A && s.entrySource === "IMPORT" && s.billableAmount.toString() === "0" && s.importBatchId === "drl-aaaaaaaaaaaa"));
    const row2 = stored.find((s) => s.plodRef === "P-9")!;
    assert.deepEqual([row2.projectId, row2.rigId, row2.holeNumber, row2.areaLocation, row2.fromMeter!.toString(), row2.toMeter!.toString(), row2.metres!.toString(), row2.workHours!.toString(), row2.workDate.toISOString().slice(0, 10)], [p1.id, rigA.id, "DH-2", "North", "0", "10", "10", "5", "2021-01-01"]);
    assert.deepEqual(stored.filter((s) => s.holeNumber === "DH-3").map((s) => s.projectId).sort(), [t1.id, t2.id].sort(), "the client column picks between two projects with the same name");
    assert.deepEqual(res.created.map((c) => c.id).sort(), stored.map((s) => s.id).sort());
    // insert-only: no project, client, rig, billing or revenue row was created or changed; one batch audit entry
    const after = await other();
    assert.deepEqual({ ...after, audits: 0 }, { ...before, audits: 0 }, "no rig, project, client, revenue, invoice, plod or expense was touched");
    assert.equal(after.audits - before.audits, 1);
    const audits = await base.auditLog.findMany({ where: { module: "drilling-import" } });
    assert.equal(audits.length, 1);
    assert.deepEqual([audits[0].actorId, audits[0].actorRole, audits[0].action, audits[0].entityId], [adminA.id, "ADMIN", "import", COMPANY_A]);
    assert.match(audits[0].description ?? "", /priced once from the rate card in force/);
    assert.equal(await base.drillingSummary.count({ where: { companyId: B } }), 0, "company B has nothing");

    // ---- idempotent re-run (same sheet, and the same rows on a different sheet) ----
    const again = await asA(() => applyDrillSheet(db, sheet(rows), { companyId: COMPANY_A, actor, sheetSha256: "a".repeat(64), now: NOW }));
    assert.deepEqual([again.created.length, again.batchId, again.summary.alreadyImported], [0, null, 5]);
    const again2 = await asA(() => applyDrillSheet(db, sheet(rows), { companyId: COMPANY_A, actor, sheetSha256: "b".repeat(64), now: NOW }));
    assert.equal(again2.created.length, 0);
    assert.equal(await total(), 4);
    assert.deepEqual(await other(), after, "the re-runs wrote nothing, not even an audit entry");

    // ---- row-level errors: nothing written ----
    await assert.rejects(asA(() => applyDrillSheet(db, sheet([R({ row: "d0001", hole: "OK-1" }), R({ row: "d0002", date: "nope" })]), { companyId: COMPANY_A, actor, sheetSha256: "c".repeat(64), now: NOW })), (e) => e instanceof DrillPlanBlockedError && e.plan.errors.length === 1);
    assert.equal(await total(), 4);

    // ---- all-or-nothing: a failure on the last insert rolls back the earlier rows and the audit entry ----
    await base.$executeRawUnsafe(`CREATE FUNCTION drill_boom() RETURNS trigger AS $$ BEGIN IF NEW."holeNumber" = 'BOOM' THEN RAISE EXCEPTION 'boom'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await base.$executeRawUnsafe(`CREATE TRIGGER drill_boom BEFORE INSERT ON "DrillingSummary" FOR EACH ROW EXECUTE FUNCTION drill_boom()`);
    await assert.rejects(asA(() => applyDrillSheet(db, sheet([R({ row: "d0001", hole: "FINE" }), R({ row: "d0002", hole: "BOOM" })]), { companyId: COMPANY_A, actor, sheetSha256: "d".repeat(64), now: NOW })), /boom/);
    assert.equal(await total(), 4);
    assert.deepEqual(await other(), after, "no row and no audit entry survived");
    await base.$executeRawUnsafe(`DROP TRIGGER drill_boom ON "DrillingSummary"`);
    await base.$executeRawUnsafe(`DROP FUNCTION drill_boom()`);

    // ---- concurrency: six imports of the same sheet insert once (per-company advisory lock); company B is independent ----
    const raceRows = [R({ row: "d0001", hole: "RACE-1", project: "Cli Pit" }), R({ row: "d0002", hole: "RACE-2", project: "Cli Pit" })];
    const results = await Promise.all(Array.from({ length: 6 }, () => asA(() => applyDrillSheet(db, sheet(raceRows), { companyId: COMPANY_A, actor, sheetSha256: "e".repeat(64), now: NOW }))));
    assert.deepEqual(results.map((r) => r.created.length).sort(), [0, 0, 0, 0, 0, 2]);
    assert.equal(await base.drillingSummary.count({ where: { projectId: cli.id } }), 2);
    const [bRes] = await Promise.all([
      runAsCompany(B, async () => applyDrillSheet(db, sheet([R({ project: "B Pit", rig: "DRILL-RIG-B" })]), { companyId: B, actor: { id: adminB.id, name: "B Admin", role: "ADMIN" }, sheetSha256: "f".repeat(64), now: NOW })),
      asA(() => applyDrillSheet(db, sheet(raceRows), { companyId: COMPANY_A, actor, sheetSha256: "e".repeat(64), now: NOW }))
    ]);
    assert.equal(bRes.created.length, 1);
    assert.equal(await base.drillingSummary.count({ where: { companyId: B, projectId: pB.id, rigId: rigB.id } }), 1);
    assert.equal(await n(`SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`), 0, "no advisory lock left behind");

    // ---- dec4 §3 audited replace through the importer: same id, old values in the audit log, sign-off on the diff ----
    const target = stored.find((x) => x.plodRef === "P-9")!; // Pit One, 2021-01-01, DH-2, rig A, North, 0-10, 10 m, 5 h
    const fixRow = (o: Partial<DrillRow>) => R({ row: "d0001", hole: "DH-2", rig: "drill-rig-1", plod: "P-9", area: "North East", toM: "12", metres: "12", ...o });
    const corrRows = [fixRow({}), R({ row: "d0002" }), R({ row: "d0003", hole: "DH-NEW" })];
    const cdry = await asA(() => dryRunDrillSheet(db, sheet(corrRows)));
    assert.deepEqual(cdry.errors, []);
    assert.deepEqual([cdry.corrections.length, cdry.toAdd.length, cdry.exists], [1, 1, ["d0002"]], "one correction, one new row, one unchanged");
    assert.deepEqual([cdry.corrections[0].id, cdry.corrections[0].changes.map((c) => c.field)], [target.id, ["area", "to_m", "metres"]]);
    const rsha = "9".repeat(64);
    const beforeR = await other();
    const totalR = await total();
    await assert.rejects(asA(() => applyDrillSheet(db, sheet(corrRows), { companyId: COMPANY_A, actor, sheetSha256: rsha, now: NOW })), SignOffMismatchError, "corrections need a sign-off code");
    await assert.rejects(asA(() => applyDrillSheet(db, sheet(corrRows), { companyId: COMPANY_A, actor, sheetSha256: rsha, signOff: rsha.slice(0, 12), now: NOW })), /sign-off does not match/, "the bare sheet code does not sign a diff");
    assert.deepEqual([await other(), await total()], [beforeR, totalR], "refused: nothing written");
    const rcode = replaceSignOff(rsha, cdry.corrections);
    const rres = await asA(() => applyDrillSheet(db, sheet(corrRows), { companyId: COMPANY_A, actor, sheetSha256: rsha, signOff: rcode, now: NOW }));
    assert.deepEqual([rres.created.length, rres.replaced.map((r) => r.id)], [1, [target.id]]);
    const fixed = await base.drillingSummary.findUniqueOrThrow({ where: { id: target.id } });
    assert.deepEqual([fixed.areaLocation, fixed.toMeter!.toString(), fixed.metres!.toString(), fixed.importBatchId, fixed.createdAt.getTime(), fixed.billableAmount.toString()], ["North East", "12", "12", target.importBatchId, target.createdAt.getTime(), "0"], "same id, new values; batch, createdAt and billable 0 kept");
    assert.equal(await total(), totalR + 1, "replaced in place; only the new hole was inserted");
    const ra = await base.auditLog.findMany({ where: { module: "drilling-replace" } });
    assert.equal(ra.length, 1);
    assert.deepEqual([ra[0].entityType, ra[0].entityId, ra[0].action, ra[0].actorId, ra[0].actorRole, ra[0].companyId], ["drilling-summary", target.id, "replace", adminA.id, "ADMIN", COMPANY_A]);
    assert.deepEqual(JSON.parse(ra[0].beforeValueJson!), { area: "North", to_m: "10.00", metres: "10.00" }, "the old values are in the audit log");
    const raAfter = JSON.parse(ra[0].afterValueJson!);
    assert.deepEqual([raAfter.batch, raAfter.table, raAfter.id, raAfter.signOff, raAfter.changes[2]], ["drl-999999999999", "DrillingSummary", target.id, rcode, { field: "metres", old: "10.00", new: "12.00" }]);
    assert.equal((await other()).audits - beforeR.audits, 2, "one replace entry and one batch entry, same transaction");
    const rr = await asA(() => applyDrillSheet(db, sheet(corrRows), { companyId: COMPANY_A, actor, sheetSha256: rsha, now: NOW }));
    assert.deepEqual([rr.created.length, rr.replaced.length, rr.summary.corrections], [0, 0, 0], "re-run: the corrected row is now unchanged");
    // a code signs the OLD values too: if the stored row changes after the dry run, the old code is refused
    const staleRows = [fixRow({ toM: "11", metres: "11" })];
    const staleCode = replaceSignOff(rsha, (await asA(() => dryRunDrillSheet(db, sheet(staleRows)))).corrections);
    const otherSha = "8".repeat(64);
    const firstRows = [fixRow({ toM: "13", metres: "13" })];
    await asA(async () => applyDrillSheet(db, sheet(firstRows), { companyId: COMPANY_A, actor, sheetSha256: otherSha, signOff: replaceSignOff(otherSha, (await dryRunDrillSheet(db, sheet(firstRows))).corrections), now: NOW }));
    await assert.rejects(asA(() => applyDrillSheet(db, sheet(staleRows), { companyId: COMPANY_A, actor, sheetSha256: rsha, signOff: staleCode, now: NOW })), /sign-off does not match/, "stale code: the stored value moved on");
    // all-or-nothing: an insert failing after the replace rolls back the replace and its audit entry
    await base.$executeRawUnsafe(`CREATE FUNCTION drill_boom2() RETURNS trigger AS $$ BEGIN IF NEW."holeNumber" = 'BOOM' THEN RAISE EXCEPTION 'boom2'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await base.$executeRawUnsafe(`CREATE TRIGGER drill_boom2 BEFORE INSERT ON "DrillingSummary" FOR EACH ROW EXECUTE FUNCTION drill_boom2()`);
    const boomRows = [fixRow({ toM: "14", metres: "14" }), R({ row: "d0002", hole: "BOOM" })];
    const auditsBoom = await base.auditLog.count();
    await assert.rejects(asA(async () => applyDrillSheet(db, sheet(boomRows), { companyId: COMPANY_A, actor, sheetSha256: rsha, signOff: replaceSignOff(rsha, (await dryRunDrillSheet(db, sheet(boomRows))).corrections), now: NOW })), /boom2/);
    assert.equal((await base.drillingSummary.findUniqueOrThrow({ where: { id: target.id } })).metres!.toString(), "13", "the replace rolled back");
    assert.equal(await base.auditLog.count(), auditsBoom, "and its audit entry");
    await base.$executeRawUnsafe(`DROP TRIGGER drill_boom2 ON "DrillingSummary"`);
    await base.$executeRawUnsafe(`DROP FUNCTION drill_boom2()`);
    // company B cannot reach A's rows: its plan never sees them
    const bTry = await runAsCompany(B, () => dryRunDrillSheet(db, sheet(corrRows)));
    assert.equal(bTry.corrections.length, 0);
    await assert.rejects(base.drillingSummary.update({ where: { id: target.id }, data: { metres: "1" } }), /locked historical records/, "outside the path, still locked");

    // ---- dec4 §2 billing feed through the importer: priced once from the rate card in force, unpriced rows priced by a signed correction ----
    const bp = await asA(() => db.project.create({ data: { clientId: cx.id, name: "Rate Pit", location: "L", startDate: new Date("2020-01-01") } }));
    const rateRows = [R({ row: "d0001", project: "Rate Pit", date: "2021-02-01", hole: "RP-1" }), R({ row: "d0002", project: "Rate Pit", date: "2021-02-01", hole: "RP-2", metres: "20", toM: "20" })];
    const bsha1 = "a1".repeat(32);
    const b1 = await asA(() => applyDrillSheet(db, sheet(rateRows), { companyId: COMPANY_A, actor, sheetSha256: bsha1, now: NOW }));
    assert.deepEqual([b1.created.length, b1.summary.pricedByBasis], [2, { NONE: 2 }], "no contract rate yet: nothing billable");
    const rp = () => base!.drillingSummary.findMany({ where: { projectId: bp.id }, orderBy: { holeNumber: "asc" } });
    assert.deepEqual((await rp()).map((x) => [x.billableAmount.toString(), x.billableBasis]), [["0", "NONE"], ["0", "NONE"]]);
    await asA(() => db.project.update({ where: { id: bp.id }, data: { contractRatePerM: 85 } }));
    await asA(() => db.projectBillingRateItem.create({ data: { projectId: bp.id, itemCode: "METER_DRILLED", label: "Metres", unit: "metre", unitRate: 100, effectiveFrom: new Date("2021-02-01") } }));
    const bdry = await asA(() => dryRunDrillSheet(db, sheet(rateRows)));
    assert.deepEqual(bdry.corrections.map((c) => c.changes.map((x) => x.field)), [["billable_amount", "billable_basis"], ["billable_amount", "billable_basis"]], "unpriced rows become pricing corrections");
    await assert.rejects(asA(() => applyDrillSheet(db, sheet(rateRows), { companyId: COMPANY_A, actor, sheetSha256: bsha1, now: NOW })), SignOffMismatchError, "pricing needs the diff sign-off");
    const b2 = await asA(() => applyDrillSheet(db, sheet(rateRows), { companyId: COMPANY_A, actor, sheetSha256: bsha1, signOff: replaceSignOff(bsha1, bdry.corrections), now: NOW }));
    assert.deepEqual([b2.replaced.length, b2.created.length], [2, 0]);
    assert.deepEqual((await rp()).map((x) => [x.billableAmount.toString(), x.billableBasis]), [["1000", "LINES"], ["2000", "LINES"]], "metres x the METER_DRILLED rate in force");
    const pa = await base.auditLog.findFirstOrThrow({ where: { module: "drilling-replace", entityId: (await rp())[0].id } });
    assert.deepEqual(JSON.parse(pa.beforeValueJson!), { billable_amount: "0.00", billable_basis: "NONE" }, "the old amount is in the audit log");
    // a rate-card edit never re-prices history; a new row on a later date uses the card in force then
    await base.projectBillingRateItem.updateMany({ where: { projectId: bp.id }, data: { effectiveTo: new Date("2021-02-28") } });
    await asA(() => db.projectBillingRateItem.create({ data: { projectId: bp.id, itemCode: "WORK_TIME", label: "Hours", unit: "hours", unitRate: 40 } }));
    const later = [...rateRows, R({ row: "d0003", project: "Rate Pit", date: "2021-03-05", hole: "RP-3" })];
    const b3 = await asA(() => applyDrillSheet(db, sheet(later), { companyId: COMPANY_A, actor, sheetSha256: "a2".repeat(32), now: NOW }));
    assert.deepEqual([b3.created.length, b3.replaced.length, b3.summary.pricedByBasis], [1, 0, { LINES: 1 }]);
    assert.deepEqual((await rp()).map((x) => x.billableAmount.toString()), ["1000", "2000", "200"], "priced rows untouched; RP-3: METER_DRILLED expired, 5 h x 40");
    const b3audit = await base.auditLog.findFirstOrThrow({ where: { module: "drilling-import", entityId: COMPANY_A }, orderBy: { createdAt: "desc" } });
    assert.ok(!/1000|2000|"200"/.test(b3audit.description ?? ""), "the batch description carries no amounts");
    // a corrected measurement re-prices with the card in force on the summary date
    const fixRp = [R({ row: "d0001", project: "Rate Pit", date: "2021-02-01", hole: "RP-1", toM: "12", metres: "12" })];
    const fdry = await asA(() => dryRunDrillSheet(db, sheet(fixRp)));
    assert.deepEqual(fdry.corrections[0].changes.slice(-1), [{ field: "billable_amount", old: "1000.00", new: "1400.00" }]);
    await asA(() => applyDrillSheet(db, sheet(fixRp), { companyId: COMPANY_A, actor, sheetSha256: "a3".repeat(32), signOff: replaceSignOff("a3".repeat(32), fdry.corrections), now: NOW }));
    assert.equal((await rp())[0].billableAmount.toString(), "1400", "12 m x 100 + 5 h x 40 (WORK_TIME in force from the project start)");
    // Sentinel SF: a non-USD rate line with no booked FX rate leaves the summary unpriced; it never falls back to the USD contract rate.
    const fxp = await asA(() => db.project.create({ data: { clientId: cx.id, name: "Fx Hold Pit", location: "L", startDate: new Date("2020-01-01"), contractRatePerM: 85 } }));
    await asA(() => db.projectBillingRateItem.create({ data: { projectId: fxp.id, itemCode: "METER_DRILLED", label: "Metres", unit: "m", unitRate: 100, originalAmount: "230000", originalCurrency: "TZS" } }));
    const fxRows = [R({ row: "d0001", project: "Fx Hold Pit", date: "2021-04-01", hole: "FX-1" })];
    const fxDry = await asA(() => dryRunDrillSheet(db, sheet(fxRows)));
    assert.deepEqual([fxDry.toAdd[0].billableBasis, fxDry.toAdd[0].billableAmount, fxDry.billing!.heldFx.length], ["NONE", "0.00", 1]);
    await asA(() => applyDrillSheet(db, sheet(fxRows), { companyId: COMPANY_A, actor, sheetSha256: "a4".repeat(32), now: NOW }));
    const fxRow = await base.drillingSummary.findFirstOrThrow({ where: { projectId: fxp.id } });
    assert.deepEqual([fxRow.billableAmount.toString(), fxRow.billableBasis], ["0", "NONE"], "held FX line: unpriced, not metres x the USD contract rate");
    // once the FX rate is booked the NONE row is priced by a signed correction
    await base.projectBillingRateItem.updateMany({ where: { projectId: fxp.id }, data: { fxRate: "2300", fxRateDate: new Date("2020-01-01"), fxSource: "TEST" } });
    const fxDry2 = await asA(() => dryRunDrillSheet(db, sheet(fxRows)));
    assert.deepEqual(fxDry2.corrections[0].changes, [{ field: "billable_amount", old: "0.00", new: "1000.00" }, { field: "billable_basis", old: "NONE", new: "LINES" }]);

    // Wave 2 lines: RIG_MOVE bills from the pack-move-set value; STANDBY has no source field (REVIEW, adds 0)
    const lnp = await asA(() => db.project.create({ data: { clientId: cx.id, name: "Lines Pit", location: "L", startDate: new Date("2020-01-01"), contractRatePerM: 85 } }));
    await asA(() => db.projectBillingRateItem.createMany({ data: [
      { projectId: lnp.id, itemCode: "METER_DRILLED", label: "Metres", unit: "m", unitRate: 100 },
      { projectId: lnp.id, itemCode: "RIG_MOVE", label: "Rig move", unit: "move", unitRate: 1500 },
      { projectId: lnp.id, itemCode: "STANDBY", label: "Standby", unit: "hour", unitRate: 120 }
    ] }));
    const lnRows = [R({ row: "d0001", project: "Lines Pit", date: "2021-05-01", hole: "LN-1", packMove: "2" }), R({ row: "d0002", project: "Lines Pit", date: "2021-05-02", hole: "LN-2", packMove: "1.5" })];
    const lnDry = await asA(() => dryRunDrillSheet(db, sheet(lnRows)));
    assert.deepEqual(lnDry.toAdd.map((a) => a.billableAmount), ["4000.00", "1000.00"], "10 m x 100 + 2 moves x 1500; a fractional pack-move value adds 0");
    assert.deepEqual([lnDry.billing!.notWhole, lnDry.billing!.missingSource.map((m) => m.itemCode)], [[{ row: "d0002", itemCode: "RIG_MOVE" }], ["STANDBY", "STANDBY"]]);
    await asA(() => applyDrillSheet(db, sheet(lnRows), { companyId: COMPANY_A, actor, sheetSha256: "a5".repeat(32), now: NOW }));
    const lnStored = await base.drillingSummary.findMany({ where: { projectId: lnp.id }, orderBy: { workDate: "asc" } });
    assert.deepEqual(lnStored.map((x) => [x.billableAmount.toString(), x.billableBasis]), [["4000", "LINES"], ["1000", "LINES"]]);
    const lnAudit = await base.auditLog.findFirstOrThrow({ where: { module: "drilling-import", entityId: COMPANY_A }, orderBy: { createdAt: "desc" } });
    assert.ok(!/4000|1500/.test(lnAudit.description ?? ""), "no amounts in the batch description");
    await base.projectBillingRateItem.updateMany({ where: { projectId: lnp.id, itemCode: "RIG_MOVE" }, data: { unitRate: 9999 } });
    const lnDry2 = await asA(() => dryRunDrillSheet(db, sheet(lnRows)));
    assert.deepEqual([lnDry2.corrections.length, lnDry2.toAdd.length], [0, 0], "a priced move row is not re-priced by a rate-card edit");

    // the API never returns the amount
    const apiSrc = fs.readFileSync("src/app/api/drilling-summaries/route.ts", "utf8");
    assert.match(apiSrc, /costsVisible \? \{ billableAmount/, "the summaries API returns the amount only when the cost toggle allows (test-mc-drilling-summaries-screen, test-mc-cost-visibility)");

    // ---- the CLI end to end (child process, scratch DB, files outside the repo) ----
    const env: Record<string, string | undefined> = { ...process.env, DATABASE_URL: scratch.url, GEOFIELDS_MC_TEST: "1" };
    delete env.VERCEL_ENV;
    const run = (args: string[], extra: Record<string, string> = {}) => spawnSync(process.execPath, ["--import", "tsx", "scripts/import-drilling-summaries.ts", ...args], { env: { ...env, ...extra } as NodeJS.ProcessEnv, encoding: "utf8", cwd: process.cwd() });
    const xlsx = path.join(tmp, "synthetic.xlsx");
    const head = ["Quote Items", "Hole No", "From", "To", "HRS", "Day Rate"];
    fs.writeFileSync(xlsx, buildXlsx([
      { name: "DD_Charges", rows: [["Client:", "Cli Test Co"], ["Job No", "Cli Pit"], ["Area", "Cli Basin"], [], head, ["2022-03-01", "HOLE-CLI-77", 0, 30, 9, 424242], ["2022-03-02", "HOLE-CLI-78", 30, 55, 8, 424242], ["2022-03-03", undefined, undefined, undefined, 4]] },
      { name: "Unknown Sheet", rows: [["Job No", "No Such Project"], [], head, ["2022-04-01", "HOLE-CLI-90", 0, 5, 1]] },
      { name: "Pivot", rows: [["Row Labels", "x"]] }
    ]));
    const outDir = path.join(tmp, "out");
    const names = ["Cli Test Co", "Cli Pit", "Cli Basin", "HOLE-CLI-77", "HOLE-CLI-78", "HOLE-CLI-90", "No Such Project", "DD_Charges", "Unknown Sheet", "Other Test Co", "424242"];
    const noNames = (r: { stdout: string; stderr: string }, what: string) => { for (const x of names) assert.ok(!(r.stdout + r.stderr).includes(x), `${what}: output must not contain customer text (${x})`); };
    const inRepo = run(["extract", `--company=${companyA}`, `--input=${xlsx}`, `--out=${path.join(process.cwd(), "tmp-drill-out")}`]);
    assert.match(inRepo.stderr, /inside the repository/); assert.ok(!fs.existsSync(path.join(process.cwd(), "tmp-drill-out")));
    assert.match(run(["extract", `--company=${companyA}`, `--input=${xlsx}`, `--out=${outDir}`], { VERCEL_ENV: "production" }).stderr, /production environment/);
    const remote = run(["extract", `--company=${companyA}`, `--input=${xlsx}`, `--out=${outDir}`], { DATABASE_URL: "postgresql://u@db.remote.example.invalid/x" });
    assert.match(remote.stderr, /GEOFIELDS_PROD_DB_HOSTS is not set/); assert.ok(!remote.stderr.includes("db.remote.example.invalid"));
    const notAllowed = run(["extract", `--company=${companyA}`, `--input=${xlsx}`, `--out=${outDir}`], { DATABASE_URL: "postgresql://u@ep-fake-qa-33333333.example.neon.tech/x", GEOFIELDS_PROD_DB_HOSTS: "ep-fake-alpha-00000000.example.neon.tech" });
    assert.match(notAllowed.stderr, /not named in GEOFIELDS_SEED_ALLOWED_HOSTS/); assert.ok(!notAllowed.stderr.includes("ep-fake-qa-33333333"));
    // Item 9: DATABASE_URL itself must be in the environment; another URL variable does not stand in for it.
    const noUrl = run(["extract", `--company=${companyA}`, `--input=${xlsx}`, `--out=${outDir}`], { DATABASE_URL: "", POSTGRES_URL: scratch.url });
    assert.notEqual(noUrl.status, 0); assert.match(noUrl.stderr, /DATABASE_URL is not set in the process environment/);
    assert.ok(!fs.existsSync(outDir), "refused before anything was written");
    const ext = run(["extract", `--company=${companyA}`, `--input=${xlsx}`, `--out=${outDir}`]);
    assert.equal(ext.status, 0, ext.stderr); noNames(ext, "extract");
    const csvPath = path.join(outDir, "drilling-review-sheet.csv");
    assert.equal(fs.statSync(csvPath).mode & 0o777, 0o600);
    assert.ok(fs.existsSync(path.join(outDir, "drilling-review-sheet.html")));
    assert.notEqual(run(["extract", `--company=${companyA}`, `--input=${xlsx}`, `--out=${outDir}`]).status, 0, "never overwrites");
    const parsed = parseDrillCsv(fs.readFileSync(csvPath, "utf8"));
    assert.deepEqual(parsed.rows.map((r) => [r.project, r.client, r.action]), [["Cli Pit", "Cli Test Co", "add"], ["Cli Pit", "Cli Test Co", "add"], ["Cli Pit", "Cli Test Co", "skip"], ["", "", "review"]], "the title block linked the known project and its client; the unknown sheet needs a project");
    const csvText = fs.readFileSync(csvPath, "utf8");
    assert.ok(!csvText.includes("424242"), "the day-rate column is never read");
    const dryUnedited = run(["import", `--company=${companyA}`, `--sheet=${csvPath}`]);
    assert.equal(dryUnedited.status, 2); assert.match(dryUnedited.stdout, /still `review`/); assert.match(dryUnedited.stdout, /No sign-off code/); noNames(dryUnedited, "unedited dry run");
    const sheetPath = path.join(tmp, "edited.csv");
    fs.writeFileSync(sheetPath, renderDrillCsv(parsed.company, parsed.rows.map((r) => (r.action === "review" ? { ...r, action: "skip" } : r))));
    const totalBefore = await total();
    const dryRun = run(["import", `--company=${companyA}`, `--sheet=${sheetPath}`]);
    assert.equal(dryRun.status, 0, dryRun.stdout + dryRun.stderr); noNames(dryRun, "dry run");
    const code = /sign-off code: ([0-9a-f]{12})/.exec(dryRun.stdout)![1];
    assert.equal(await total(), totalBefore, "the dry run wrote nothing");
    const exec = (extra: string[]) => run(["import", `--company=${companyA}`, `--sheet=${sheetPath}`, "--execute", ...extra]);
    assert.match(exec([`--actor=drill-admin-a@example.invalid`, `--sign-off=${"0".repeat(12)}`]).stderr, /sign-off does not match/);
    assert.match(exec([`--actor=drill-manager-a@example.invalid`, `--sign-off=${code}`]).stderr, /not an active Admin/);
    assert.match(run(["import", `--company=drill-b`, `--sheet=${sheetPath}`]).stderr, /no company with that code|different company/);
    assert.equal(await total(), totalBefore, "refused runs wrote nothing");
    const done = exec([`--actor=drill-admin-a@example.invalid`, `--sign-off=${code}`]);
    assert.equal(done.status, 0, done.stdout + done.stderr); noNames(done, "execute");
    assert.ok(!(done.stdout + done.stderr).includes("drill-admin-a"), "the actor's email is never printed");
    assert.equal(await total(), totalBefore + 2);
    const manifestPath = `${sheetPath}.drilling-manifest.json`;
    assert.equal(fs.statSync(manifestPath).mode & 0o777, 0o600);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    assert.deepEqual([manifest.created.length, manifest.companyId], [2, COMPANY_A]);
    assert.ok(!JSON.stringify(manifest).includes("HOLE-CLI") && !JSON.stringify(manifest).includes("Cli "), "the manifest holds ids, not names");
    assert.match(exec([`--actor=drill-admin-a@example.invalid`, `--sign-off=${code}`]).stderr, /already has a manifest/);
    fs.rmSync(manifestPath);
    const noop = exec([`--actor=drill-admin-a@example.invalid`, `--sign-off=${code}`]);
    assert.equal(noop.status, 0, noop.stdout + noop.stderr);
    assert.equal(await total(), totalBefore + 2, "even without the manifest, a re-run adds nothing");
    assert.ok(!fs.existsSync(manifestPath), "no manifest is written when nothing was created");
    assert.match(noop.stdout, /"manifest": null/, "the output names no manifest path");
    // ---- CLI: a corrected sheet prints field names only, writes the old -> new diff to a private file, and needs the diff code ----
    const corrected = parseDrillCsv(fs.readFileSync(sheetPath, "utf8"));
    const firstAdd = corrected.rows.findIndex((r) => r.action === "add");
    corrected.rows[firstAdd] = { ...corrected.rows[firstAdd], toM: "31", metres: "31" };
    const fixPath = path.join(tmp, "corrected.csv");
    fs.writeFileSync(fixPath, renderDrillCsv(corrected.company, corrected.rows));
    const cliDry = run(["import", `--company=${companyA}`, `--sheet=${fixPath}`]);
    assert.equal(cliDry.status, 0, cliDry.stdout + cliDry.stderr); noNames(cliDry, "correction dry run");
    assert.match(cliDry.stdout, /REPLACE d\d+ \(DrillingSummary\): to_m, metres/);
    const diffCode = /Diff sign-off code: ([0-9a-f]{12})/.exec(cliDry.stdout)![1];
    const diffPath = `${fixPath}.replace-diff-${diffCode}.csv`;
    assert.equal(fs.statSync(diffPath).mode & 0o777, 0o600);
    assert.match(fs.readFileSync(diffPath, "utf8"), /DrillingSummary,[^,]+,to_m,30\.00,31\.00/);
    // Sentinel 10: a repeat dry run of the same diff reuses the identical file; a tampered or loosened file is refused, never trusted
    assert.equal(run(["import", `--company=${companyA}`, `--sheet=${fixPath}`]).status, 0, "same diff, same file: fine");
    const goodDiff = fs.readFileSync(diffPath, "utf8");
    fs.writeFileSync(diffPath, goodDiff.replace("31.00", "99.00"));
    const tampered = run(["import", `--company=${companyA}`, `--sheet=${fixPath}`]);
    assert.notEqual(tampered.status, 0); assert.match(tampered.stderr, /already exists with different content/);
    fs.writeFileSync(diffPath, goodDiff); fs.chmodSync(diffPath, 0o644);
    assert.match(run(["import", `--company=${companyA}`, `--sheet=${fixPath}`]).stderr, /not private/);
    fs.chmodSync(diffPath, 0o600);
    const fixExec = (code2: string) => run(["import", `--company=${companyA}`, `--sheet=${fixPath}`, "--execute", "--actor=drill-admin-a@example.invalid", `--sign-off=${code2}`]);
    const { sha256: fixSha } = { sha256: crypto.createHash("sha256").update(fs.readFileSync(fixPath)).digest("hex") };
    assert.match(fixExec(fixSha.slice(0, 12)).stderr, /sign-off does not match/, "the sheet code alone does not sign corrections");
    const fixDone = fixExec(diffCode);
    assert.equal(fixDone.status, 0, fixDone.stdout + fixDone.stderr); noNames(fixDone, "correction execute");
    assert.match(fixDone.stdout, /"replaced": 1/);
    assert.equal(JSON.parse(fs.readFileSync(`${fixPath}.drilling-manifest.json`, "utf8")).replaced.length, 1, "a correction-only run writes a manifest");
    console.log("drilling-import db passed: migration on top of the contract step (rollback, re-apply, idempotent, 108 cfk); locked (UPDATE, DELETE, TRUNCATE), billable 0, tenant FKs; Admin-only; audited replace (GUC + same-transaction audit entry, key fields fixed, diff sign-off, stale code refused, all-or-nothing); scoped; same-transaction audit; idempotent; all-or-nothing; advisory lock; CLI guards, sign-off, manifest, no customer text; billing feed (migration rollback, compute-once lock, priced at import, pricing corrections signed, rate card in force)");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    await base?.$disconnect();
    await scratch.drop();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
