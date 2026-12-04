// Wave 2 item 3 (historical drilling summaries) on a real Postgres, SYNTHETIC data only. The new migration is applied ON TOP of the contract step
// (100300/100500, no companyId default): rolled back, then re-applied after the contract tree, and re-applied again (idempotent). Then: table
// rules (locked, billable 0, tenant FKs), Admin-only actor, insert-only, company scoping, same-transaction audit, idempotent re-run, all-or-nothing
// rollback, per-company advisory lock under concurrency, billing/rig/project tables untouched, and the CLI end to end with no customer text in its output.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

import { runAsCompany } from "../src/lib/db/company-context";
import { createScopedPrisma } from "../src/lib/db/scoped-prisma";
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
    assert.equal(await n(`SELECT count(*) AS n FROM pg_constraint WHERE conname LIKE 'cfk\\_%'`), 106, "back to the 106 contract-step cfk rows");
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
    assert.equal(await n(`SELECT count(*) AS n FROM pg_constraint WHERE conname LIKE 'cfk\\_%'`), 108, "106 + cfk_DrillingSummary_projectId and _rigId");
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
    await assert.rejects(base.drillingSummary.create({ data: raw({ entrySource: "MANUAL" }) as never }), /entry_check/);
    await assert.rejects(base.drillingSummary.create({ data: raw({ billableAmount: "1" }) as never }), /entry_check/);
    await assert.rejects(base.drillingSummary.create({ data: raw({ metres: "-1" }) as never }), /numbers_check/);
    await assert.rejects(base.drillingSummary.create({ data: raw({ fromMeter: "10", toMeter: "5" }) as never }), /numbers_check/);
    await assert.rejects(base.drillingSummary.create({ data: raw({ projectId: pB.id }) as never }), /cfk_DrillingSummary_projectId/, "another company's project is refused by the composite FK");
    await assert.rejects(base.drillingSummary.create({ data: raw({ rigId: rigB.id }) as never }), /cfk_DrillingSummary_rigId/, "another company's rig is refused");
    await assert.rejects(base.drillingSummary.update({ where: { id: t.id }, data: { metres: "6" } }), /locked historical records/, "locked: no UPDATE");
    await assert.rejects(base.$executeRawUnsafe(`TRUNCATE "DrillingSummary"`), /cannot be truncated/, "BEFORE TRUNCATE guard");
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
    await base.drillingSummary.delete({ where: { id: t.id } });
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
    assert.match(audits[0].description ?? "", /Billable amount 0/);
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
    console.log("drilling-import db passed: migration on top of the contract step (rollback, re-apply, idempotent, 108 cfk); locked, billable 0, tenant FKs; Admin-only; insert-only; scoped; same-transaction audit; idempotent; all-or-nothing; advisory lock; CLI guards, sign-off, manifest, no customer text");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    await base?.$disconnect();
    await scratch.drop();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
