// Wave 2 dated rate history (CONTRACT migration 20261204180000_wave2_rate_history, applied by the contract tree after 100300/100500) on a real Postgres, SYNTHETIC data only. Covers: the indexes (old unique gone, partial
// unique + 3-column unique present), two dated lines for one code INSERT, a second NULL-from line and a repeated date are REJECTED by the database, other codes / projects /
// companies never collide, the live routes price a report with the rate in force on its date across the history (and validate staged lines against the right line),
// saving the project rate card keeps the dated lines, tenant isolation, the migration is safe to re-run, the rollback is lossless and re-runnable, and the tenant /
// composite-FK gates are unchanged (G1 106 cfk, G2 42 tenant companyId columns). The DB is the disposable one the runner gives this test (the rollback runs last).
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";

import * as reports from "../src/app/api/drilling-reports/route";
import { runAsCompany } from "../src/lib/db/company-context";
import { createScopedPrisma } from "../src/lib/db/scoped-prisma";
import { replaceProjectBillingRateItems } from "../src/lib/project-billing-rate-card";
import { applyContractTree, contractTenantTables, evaluateGates } from "./lib/contract-migrations";
import { assertMcTestDatabaseUrl, executeSqlFile } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const B = "cmp_ratehist_b";
const MIG = "20261204180000_wave2_rate_history";
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const M = (n: number, itemCode = "METER_DRILLED") => ({ itemCode, unit: "meter", quantity: n });
import { pickCardRows } from "../src/lib/billing/rate-history";
const pickCardRowsDb = <T extends { itemCode: string; effectiveFrom: Date | null; effectiveTo: Date | null; isActive: boolean }>(rows: T[]) => pickCardRows(rows, new Date().toISOString().slice(0, 10), "2020-01-01");
const d = (s: string | null) => (s ? new Date(s) : null);

async function main() {
  assertMcTestDatabaseUrl();
  const url = process.env.DATABASE_URL!;
  const base = new PrismaClient();
  try {
    const fx = memberFixtures(base);
    await fx.company(B, "RateHist B");
    const admin = await fx.member(COMPANY_A, "rh-admin", "ADMIN");
    await fx.member(B, "rh-admin-b", "ADMIN");
    const post = async (who: string, o: Json) => fx.json(reports.POST(fx.req("/api/drilling-reports", await fx.token(who), "POST", o) as never));

    // ---- the step is a CONTRACT migration: the pre-deploy never applies it; the contract tree does (after 100300 and 100500). Put the database in the pre-contract state first ----
    executeSqlFile(url, `prisma/rollback/${MIG}.down.sql`);
    const idxOf = async () => (await base.$queryRawUnsafe<Array<{ indexname: string; indexdef: string }>>(`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'ProjectBillingRateItem' AND schemaname = current_schema()`));
    const pre = await idxOf();
    assert.ok(pre.some((i) => i.indexname === "ProjectBillingRateItem_projectId_itemCode_key"), "before the contract step the old (projectId, itemCode) unique is still there (the new code works on it)");
    assert.ok(!pre.some((i) => i.indexname === "ProjectBillingRateItem_project_item_start_key"));
    applyContractTree(url);

    // ---- the indexes ----
    const idx = async () => (await base.$queryRawUnsafe<Array<{ indexname: string; indexdef: string }>>(`SELECT indexname, indexdef FROM pg_indexes WHERE tablename = 'ProjectBillingRateItem' AND schemaname = current_schema()`));
    let ix = await idx();
    assert.ok(!ix.some((i) => i.indexname === "ProjectBillingRateItem_projectId_itemCode_key"), "the old (projectId, itemCode) unique is gone");
    assert.match(ix.find((i) => i.indexname === "ProjectBillingRateItem_project_item_start_key")!.indexdef, /UNIQUE.*\("projectId", "itemCode"\) WHERE \("effectiveFrom" IS NULL\)/);
    assert.match(ix.find((i) => i.indexname === "ProjectBillingRateItem_projectId_itemCode_effectiveFrom_key")!.indexdef, /UNIQUE.*\("projectId", "itemCode", "effectiveFrom"\)/);

    // ---- fixtures: project A (start 2020-01-01), company B twin ----
    const client = await base.client.create({ data: { companyId: COMPANY_A, name: "RH Co" } });
    const rig = await base.rig.create({ data: { companyId: COMPANY_A, rigCode: "RH-RIG", model: "m", serialNumber: "rh-1", status: "ACTIVE" } as never });
    const mkProject = (companyId: string, clientId: string, name: string, rigId: string) => base.project.create({ data: { companyId, clientId, name, location: "L", startDate: new Date("2020-01-01"), status: "ACTIVE", assignedRigId: rigId, contractRatePerM: 7.77 } as never });
    const project = await mkProject(COMPANY_A, client.id, "RH Pit", rig.id);
    const line = (companyId: string, projectId: string, o: Record<string, unknown>) => base.projectBillingRateItem.create({ data: { companyId, projectId, label: String(o.itemCode), unit: "meter", unitRate: 85, ...o } as never });
    const reject = async (p: Promise<unknown>, msg: string) => assert.rejects(p, (e: { code?: string; message?: string }) => e.code === "P2002" || /unique/i.test(e.message ?? ""), msg);

    // ---- two dated lines for one code INSERT; the history is one code, several start dates ----
    await line(COMPANY_A, project.id, { itemCode: "METER_DRILLED", unitRate: 85, sortOrder: 10 }); // NULL from = project start
    await line(COMPANY_A, project.id, { itemCode: "METER_DRILLED", unitRate: 90, effectiveFrom: d("2026-04-01"), sortOrder: 10 });
    await line(COMPANY_A, project.id, { itemCode: "METER_DRILLED", unitRate: 99, effectiveFrom: d("2026-06-01"), effectiveTo: d("2026-06-30"), sortOrder: 10 });
    assert.equal(await base.projectBillingRateItem.count({ where: { projectId: project.id, itemCode: "METER_DRILLED" } }), 3, "three lines for one code");
    // ---- a second NULL-from line and a repeated start date are rejected ----
    await reject(line(COMPANY_A, project.id, { itemCode: "METER_DRILLED", unitRate: 1 }), "a second NULL-from line for the code");
    await reject(line(COMPANY_A, project.id, { itemCode: "METER_DRILLED", unitRate: 1, effectiveFrom: d("2026-04-01") }), "the same start date twice");
    assert.equal(await base.projectBillingRateItem.count({ where: { projectId: project.id } }), 3, "rejected inserts wrote nothing");
    // other codes and other projects do not collide
    await line(COMPANY_A, project.id, { itemCode: "WORK_TIME", unit: "hour", unitRate: 40, sortOrder: 20 });
    await line(COMPANY_A, project.id, { itemCode: "WORK_TIME", unit: "hour", unitRate: 45, effectiveFrom: d("2026-04-01"), sortOrder: 20 });
    const project2 = await mkProject(COMPANY_A, client.id, "RH Pit 2", rig.id);
    await line(COMPANY_A, project2.id, { itemCode: "METER_DRILLED", unitRate: 70 });
    // company B: same names and codes, its own history, different rates
    const clientB = await base.client.create({ data: { companyId: B, name: "RH Co B" } });
    const rigB = await base.rig.create({ data: { companyId: B, rigCode: "RH-RIG-B", model: "m", serialNumber: "rh-b", status: "ACTIVE" } as never });
    const projectB = await mkProject(B, clientB.id, "RH Pit", rigB.id);
    await line(B, projectB.id, { itemCode: "METER_DRILLED", unitRate: 500 });
    await line(B, projectB.id, { itemCode: "METER_DRILLED", unitRate: 600, effectiveFrom: d("2026-04-01") });

    // ---- the live routes price with the rate in force on the report date, across the history ----
    let hole = 0;
    const body = (o: Json) => ({ date: "2026-03-15", projectId: project.id, rigId: rig.id, holeNumber: `RH-H${++hole}`, areaLocation: "North", fromMeter: 0, toMeter: 10, totalMetersDrilled: 10, workHours: 5, shift: "DAY", ...o });
    const stored = async (id: string) => (await base.drillReport.findUniqueOrThrow({ where: { id } })).billableAmount;
    const price = async (date: string, lines: unknown[]) => {
      const res = await post(admin.id, body({ date, billableLines: lines }));
      assert.equal(res.status, 201, JSON.stringify(res.body).slice(0, 300));
      return stored(res.body!.data.id);
    };
    for (const [date, want] of [["2020-01-01", 850], ["2026-03-31", 850], ["2026-04-01", 900], ["2026-05-31", 900], ["2026-06-01", 990], ["2026-06-30", 990], ["2026-07-01", 900], ["2027-01-01", 900]] as const) {
      assert.equal(await price(date, [M(10)]), want, `10 m on ${date}`);
    }
    assert.equal(await price("2026-04-02", [{ itemCode: "WORK_TIME", unit: "hour", quantity: 2 }]), 90, "WORK_TIME history is independent of METER_DRILLED history");
    assert.equal(await price("2026-03-02", [{ itemCode: "WORK_TIME", unit: "hour", quantity: 2 }]), 80);
    // a company B report in B's own history
    const rb = await post((await fx.member(B, "rh-admin-b2", "ADMIN")).id, { ...body({ date: "2026-04-10", billableLines: [M(10)] }), projectId: projectB.id, rigId: rigB.id });
    assert.equal(rb.status, 201, JSON.stringify(rb.body).slice(0, 300));
    assert.equal(await stored(rb.body!.data.id), 6000, "company B prices from its own rates (10 m x 600)");

    // ---- staged bands with history: the same code on two dates is NOT an overlap of the band with itself ----
    const staged = await mkProject(COMPANY_A, client.id, "RH Staged", rig.id);
    await line(COMPANY_A, staged.id, { itemCode: "METER_DRILLED_0_50", unitRate: 10, depthBandStartM: 0, depthBandEndM: 50, sortOrder: 1 });
    await line(COMPANY_A, staged.id, { itemCode: "METER_DRILLED_0_50", unitRate: 12, depthBandStartM: 0, depthBandEndM: 50, effectiveFrom: d("2026-04-01"), sortOrder: 1 });
    await line(COMPANY_A, staged.id, { itemCode: "METER_DRILLED_50_100", unitRate: 20, depthBandStartM: 50, depthBandEndM: 100, sortOrder: 2 });
    for (const [date, want] of [["2026-03-15", 100], ["2026-04-15", 120]] as const) {
      const res = await post(admin.id, { ...body({ date, billableLines: [M(10, "METER_DRILLED_0_50")] }), projectId: staged.id });
      assert.equal(res.status, 201, `staged line with history on ${date}: ${JSON.stringify(res.body).slice(0, 300)}`);
      assert.equal(await stored(res.body!.data.id), want, `staged 10 m on ${date}`);
    }
    const outside = await post(admin.id, { ...body({ billableLines: [M(10, "METER_DRILLED_50_100")] }), projectId: staged.id });
    assert.equal(outside.status, 400, "a line outside the report's depth range is still refused");

    // ---- saving the project rate card keeps the dated history (the old save wiped every line and re-created undated ones) ----
    const db = createScopedPrisma(base);
    const save = (items: Json[]) => runAsCompany(COMPANY_A, () => db.$transaction((tx) => replaceProjectBillingRateItems(tx, project.id, items as never)));
    const item = (o: Json) => ({ itemCode: "METER_DRILLED", label: "Drilled meters", unit: "meter", unitRate: 85, sortOrder: 10, isActive: true, ...o });
    const wt = { itemCode: "WORK_TIME", label: "Work time", unit: "hour", unitRate: 45, sortOrder: 20, isActive: true };
    await base.projectBillingRateItem.updateMany({ where: { projectId: project.id, itemCode: "METER_DRILLED", effectiveFrom: d("2026-04-01") }, data: { originalCurrency: "TZS", originalAmount: 207000, fxRate: 2300, fxRateDate: d("2026-04-01"), fxSource: "BOT" } });
    await save([item({ unitRate: 91 }), wt]); // the form shows the card line (in force today = the 2026-04-01 line) and edits it
    const after = (await base.projectBillingRateItem.findMany({ where: { projectId: project.id } })).sort((a, b) => `${a.itemCode}|${a.effectiveFrom?.toISOString() ?? ""}`.localeCompare(`${b.itemCode}|${b.effectiveFrom?.toISOString() ?? ""}`));
    assert.deepEqual(after.map((r) => [r.itemCode, r.effectiveFrom?.toISOString().slice(0, 10) ?? null, r.unitRate]), [
      ["METER_DRILLED", null, 85], ["METER_DRILLED", "2026-04-01", 91], ["METER_DRILLED", "2026-06-01", 99], ["WORK_TIME", null, 40], ["WORK_TIME", "2026-04-01", 45]
    ], "history kept; only the card line (in force today) was edited");
    const edited = after.find((r) => r.unitRate === 91)!;
    assert.deepEqual([edited.originalCurrency, edited.originalAmount, edited.fxRate, edited.fxSource], [null, null, null, null], "a rate change clears the FX provenance of the edited line");
    await save([item({ unitRate: 91 }), wt, { itemCode: "CUSTOM_X", label: "Custom", unit: "each", unitRate: 5, sortOrder: 30, isActive: true }]);
    assert.equal(await base.projectBillingRateItem.count({ where: { projectId: project.id } }), 6, "a new code gets one plain line");
    assert.equal((await base.projectBillingRateItem.findFirstOrThrow({ where: { projectId: project.id, itemCode: "CUSTOM_X" } })).effectiveFrom, null);
    await save([item({ unitRate: 91 }), wt]);
    assert.deepEqual((await base.projectBillingRateItem.findMany({ where: { projectId: project.id, itemCode: "CUSTOM_X" } })).map((r) => r.isActive), [false], "a code the form no longer lists is kept, INACTIVE (not deleted)");
    await base.projectBillingRateItem.deleteMany({ where: { projectId: project.id, itemCode: "CUSTOM_X" } }); // housekeeping for the counts below
    assert.equal(await base.projectBillingRateItem.count({ where: { projectId: project.id, itemCode: "METER_DRILLED" } }), 3, "METER_DRILLED history still there");
    await base.projectBillingRateItem.updateMany({ where: { projectId: project.id, itemCode: "METER_DRILLED", effectiveFrom: d("2026-04-01") }, data: { unitRate: 90 } });

    // ---- removing a code keeps ALL its dated lines, INACTIVE: they never price, are never in force, and listing the code again restores them ----
    await save([wt]); // the form no longer lists METER_DRILLED
    const meterRows = () => base.projectBillingRateItem.findMany({ where: { projectId: project.id, itemCode: "METER_DRILLED" } });
    assert.deepEqual([(await meterRows()).length, (await meterRows()).every((r) => r.isActive === false)], [3, true], "removed code: three lines kept, all inactive (the old save deleted them)");
    assert.equal((await base.projectBillingRateItem.findMany({ where: { projectId: project.id, itemCode: "WORK_TIME" } })).every((r) => r.isActive), true, "other codes untouched");
    const refused = await post(admin.id, body({ date: "2026-04-10", billableLines: [M(10)] }));
    assert.equal(refused.status, 400, "a report line for a removed code is refused (not active for this project's billing setup)");
    assert.match(String(refused.body!.message), /not active/);
    const afterRemoval = await post(admin.id, body({ date: "2026-04-10", billableLines: [{ itemCode: "WORK_TIME", unit: "hour", quantity: 2 }] }));
    assert.equal(afterRemoval.status, 201);
    assert.equal(await stored(afterRemoval.body!.data.id), 90, "the remaining code still prices");
    const cardNow = await runAsCompany(COMPANY_A, () => db.projectBillingRateItem.findMany({ where: { projectId: project.id, itemCode: "METER_DRILLED" } }));
    assert.equal(pickCardRowsDb(cardNow).length, 1, "the setup form still gets ONE (archived) card line for the removed code");
    await save([item({ unitRate: 90 }), wt]); // list it again: all three lines are restored
    assert.deepEqual([(await meterRows()).length, (await meterRows()).every((r) => r.isActive)], [3, true], "listed again: every line restored");
    assert.equal(await price("2026-06-10", [M(10)]), 990, "restored history prices again (exception window 99)");
    await save([item({ unitRate: 90, isActive: false }), wt]); // archiving the code stops ALL its lines
    assert.equal((await meterRows()).every((r) => r.isActive === false), true, "archived code: every line inactive");
    assert.equal((await post(admin.id, body({ date: "2026-06-10", billableLines: [M(10)] }))).status, 400);
    await save([item({ unitRate: 90 }), wt]);
    assert.equal((await meterRows()).every((r) => r.isActive), true);

    // ---- tenant isolation: A's scoped client never sees B's lines; B's history is untouched by all of the above ----
    const seenA = await runAsCompany(COMPANY_A, () => db.projectBillingRateItem.findMany({ where: { itemCode: "METER_DRILLED" } }));
    assert.ok(seenA.length > 0 && seenA.every((r) => r.companyId === COMPANY_A) && !seenA.some((r) => r.projectId === projectB.id), "company A sees only its own lines");
    const seenB = await runAsCompany(B, () => db.projectBillingRateItem.findMany({ where: { projectId: projectB.id } }));
    assert.deepEqual(seenB.map((r) => r.unitRate).sort(), [500, 600], "company B's history is untouched");

    // ---- composite FK / tenant gates unchanged ----
    const gates = (await evaluateGates(base)).gates;
    const g1 = gates.find((g) => g.gate.startsWith("G1"))!;
    assert.ok(g1.ok && /^106 /.test(g1.detail), `G1: ${g1.detail}`);
    // G2's "one company" check cannot hold here (this test seeds company B on purpose); the 42 tenant companyId columns being NOT NULL is what the migration could affect.
    const tenant = contractTenantTables();
    const notNull = await base.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = current_schema() AND column_name = 'companyId' AND is_nullable = 'NO' AND table_name = ANY($1::text[])`, tenant);
    assert.deepEqual([tenant.length, Number(notNull[0].n)], [42, 42], "G2: 42 tenant tables, each companyId NOT NULL");

    // ---- the migration is safe to re-run (twice more, with history present) ----
    const countBefore = await base.projectBillingRateItem.count();
    executeSqlFile(url, `prisma/contract-migrations/${MIG}/migration.sql`);
    executeSqlFile(url, `prisma/contract-migrations/${MIG}/migration.sql`);
    ix = await idx();
    assert.equal(ix.filter((i) => /project_item_start_key|itemCode_effectiveFrom_key/.test(i.indexname)).length, 2);
    assert.ok(!ix.some((i) => i.indexname === "ProjectBillingRateItem_projectId_itemCode_key"));
    assert.equal(await base.projectBillingRateItem.count(), countBefore, "re-running rewrote nothing");
    assert.equal(Number((await base.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "_prisma_migrations" WHERE migration_name = '${MIG}'`))[0].n), 1);

    // ---- rollback: keeps ONE line per code (in force today), archives the rest, restores the old unique; re-runnable ----
    const beforeRoll = await base.projectBillingRateItem.count();
    executeSqlFile(url, `prisma/rollback/${MIG}.down.sql`);
    executeSqlFile(url, `prisma/rollback/${MIG}.down.sql`); // safe to re-run
    ix = await idx();
    assert.ok(ix.some((i) => i.indexname === "ProjectBillingRateItem_projectId_itemCode_key"), "old unique is back");
    assert.ok(!ix.some((i) => i.indexname === "ProjectBillingRateItem_project_item_start_key"), "partial unique is gone");
    const kept = await base.projectBillingRateItem.findMany({ where: { projectId: project.id }, orderBy: { itemCode: "asc" } });
    assert.deepEqual(kept.map((r) => [r.itemCode, r.unitRate]), [["METER_DRILLED", 90], ["WORK_TIME", 45]], "the line in force today is kept per code (the 2026-04-01 lines)");
    const archived = await base.$queryRawUnsafe<Array<{ itemCode: string; unitRate: number; archivedAt: Date }>>(`SELECT "itemCode", "unitRate", "archivedAt" FROM "ProjectBillingRateItemHistoryArchive" ORDER BY "itemCode", "unitRate"`);
    const total = await base.projectBillingRateItem.count();
    assert.equal(total + archived.length, beforeRoll, "nothing lost: every moved line is in the archive");
    assert.ok(archived.some((r) => r.itemCode === "METER_DRILLED" && r.unitRate === 85) && archived.some((r) => r.itemCode === "METER_DRILLED" && r.unitRate === 99), "the older and the exception lines are archived");
    assert.equal(Number((await base.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM "_prisma_migrations" WHERE migration_name = '${MIG}'`))[0].n), 0, "migration row removed");
    await reject(line(COMPANY_A, project.id, { itemCode: "METER_DRILLED", unitRate: 1, effectiveFrom: d("2030-01-01") }), "after the rollback the old one-line-per-code rule is back");
    // and it can be applied again
    executeSqlFile(url, `prisma/contract-migrations/${MIG}/migration.sql`);
    await line(COMPANY_A, project.id, { itemCode: "METER_DRILLED", unitRate: 1, effectiveFrom: d("2030-01-01") });

    console.log("rate history db passed: indexes (old unique gone, partial + 3-column unique); two dated lines insert, second NULL-from and repeated date rejected; reports priced across the history; staged lines with history; project save keeps history; tenant isolation; G1 106 / G2 42; migration re-run; lossless re-runnable rollback");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
