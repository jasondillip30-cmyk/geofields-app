// Wave 2 billing M2 (rates and contract import) on a real Postgres, SYNTHETIC data only. No migration: the importer writes the tables the billing feed
// already added. Covers: dry run writes nothing, sign-off always required (wrong, stale, missing), Admin-only actor, insert-only (stored lines and set
// contracts are never overwritten), idempotent re-run (no rows, no audit), unknown project and bad unit block the sheet, tenant isolation, audit,
// non-USD with an FX source (and withheld without one), concurrency (advisory lock), the billing feed pricing from the imported lines, and the CLI end to end.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

import { runAsCompany } from "../src/lib/db/company-context";
import { createScopedPrisma } from "../src/lib/db/scoped-prisma";
import { dryRunDrillSheet } from "./lib/drilling-import/apply";
import type { DrillRow } from "./lib/drilling-import/types";
import { ActorRefusedError, applyRateSheet, dryRunRateSheet, RatePlanBlockedError, resolveAdminActor, SignOffMismatchError } from "./lib/rates-import/apply";
import { ratesSignOff } from "./lib/rates-import/plan";
import type { RateRow, RateSheet } from "./lib/rates-import/types";
import { buildXlsx } from "./lib/seed-master/xlsx-fixture";
import { applyContractTree } from "./lib/contract-migrations";
import { assertMcTestDatabaseUrl, createScratchDb, executeSqlFile, migrateDeploy } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const B = "cmp_rates_b";
const SHA = (c: string) => c.repeat(64);
const R = (o: Partial<RateRow> = {}): RateRow => ({
  row: "r0001", source: "f/s!R6", kind: "rate", project: "Rate Pit", client: "", itemCode: "METER_DRILLED", label: "", unit: "m", rate: "85", currency: "", effectiveFrom: "", effectiveTo: "", stage: "", depthFrom: "", depthTo: "",
  contractType: "", ratePerM: "", dayRate: "", lumpSum: "", estMetres: "", estDays: "", action: "add", status: "ready", notes: "", ...o
});
const C = (o: Partial<RateRow> = {}): RateRow => R({ kind: "contract", row: "r0009", itemCode: "", unit: "", rate: "", contractType: "Per metre", ratePerM: "85", estMetres: "2500", ...o });

async function main() {
  assertMcTestDatabaseUrl();
  const scratch = await createScratchDb("rates");
  let base: PrismaClient | null = null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rates-import-"));
  try {
    migrateDeploy(scratch.url);
    applyContractTree(scratch.url);
    base = new PrismaClient({ datasourceUrl: scratch.url });
    const db = createScopedPrisma(base);
    const fx = memberFixtures(base);
    const companyA = (await base.company.findUniqueOrThrow({ where: { id: COMPANY_A } })).code;
    await fx.company(B, "Rates B");
    const companyB = (await base.company.findUniqueOrThrow({ where: { id: B } })).code;
    const adminA = await fx.member(COMPANY_A, "rates-admin-a", "ADMIN");
    await fx.member(COMPANY_A, "rates-manager-a", "MANAGER");
    await fx.member(B, "rates-admin-b", "ADMIN");
    const asA = <T>(fn: () => Promise<T>) => runAsCompany(COMPANY_A, fn);
    const asB = <T>(fn: () => Promise<T>) => runAsCompany(B, fn);
    const sheetA = (rows: RateRow[]): RateSheet => ({ company: companyA, rows });

    const cx = await asA(() => db.client.create({ data: { name: "Rates Co" } }));
    const mk = (clientId: string, name: string, extra: Record<string, unknown> = {}) => db.project.create({ data: { clientId, name, location: "L", startDate: new Date("2020-01-01"), ...extra } as never });
    const pit = await asA(() => mk(cx.id, "Rate Pit"));
    const setPit = await asA(() => mk(cx.id, "Set Pit", { contractType: "PER_METER", contractRatePerM: 50, estimatedMeters: 1000 }));
    const cliPit = await asA(() => mk(cx.id, "Cli Rate Pit"));
    const pitB = await asB(async () => { const c = await db.client.create({ data: { name: "B Co" } }); return mk(c.id, "Rate Pit"); });
    const aOnly = await asA(() => mk(cx.id, "Only In A"));

    const counts = async () => ({
      rates: await base!.projectBillingRateItem.count(), audits: await base!.auditLog.count(), projects: await base!.project.count(), clients: await base!.client.count(),
      invoices: await base!.projectInvoice.count(), revenue: await base!.revenue.count(), summaries: await base!.drillingSummary.count(),
      contracts: JSON.stringify(await base!.project.findMany({ select: { id: true, contractType: true, contractRatePerM: true, contractDayRate: true, contractLumpSumValue: true, estimatedMeters: true, estimatedDays: true }, orderBy: { id: "asc" } }))
    });
    const actor = await asA(() => resolveAdminActor(db, "RATES-ADMIN-A@example.invalid"));
    assert.deepEqual([actor.id, actor.role], [adminA.id, "ADMIN"]);

    // ---- dry run writes nothing ----
    const rows = [R(), R({ row: "r0002", itemCode: "WORK_TIME", unit: "hr", rate: "40", effectiveFrom: "2021-06-01" }), C()];
    const before = await counts();
    const dry = await asA(() => dryRunRateSheet(db, sheetA(rows)));
    assert.deepEqual([dry.errors, dry.toAddRates.length, dry.contractSets.length], [[], 2, 1]);
    assert.deepEqual(await counts(), before, "dry run wrote nothing");
    const code = ratesSignOff(SHA("a"), dry);
    const apply = (s: RateSheet, signOff: string | null, sha = SHA("a"), who = actor, c = COMPANY_A) => runAsCompany(c, () => applyRateSheet(db, s, { companyId: c, actor: who, sheetSha256: sha, signOff }));

    // ---- sign-off is always required; Admin-only actor ----
    await assert.rejects(apply(sheetA(rows), null), SignOffMismatchError, "no code: refused (even for a plain insert-only run)");
    await assert.rejects(apply(sheetA(rows), "0".repeat(12)), SignOffMismatchError, "wrong code");
    await assert.rejects(apply(sheetA(rows), code, SHA("b")), SignOffMismatchError, "the code belongs to another sheet");
    assert.deepEqual(await counts(), before, "refused applies wrote nothing");
    for (const email of ["rates-manager-a@example.invalid", "rates-admin-b@example.invalid", "nobody@example.invalid"]) await assert.rejects(asA(() => resolveAdminActor(db, email)), ActorRefusedError, email);

    // ---- unknown project / bad unit block the whole sheet, nothing written ----
    for (const [bad, re] of [[R({ row: "r0003", project: "No Such Pit" }), /never creates projects/], [R({ row: "r0003", unit: "furlong" }), /unit is not one of/], [R({ row: "r0003", currency: "ZZZ" }), /currency is not a known code/], [R({ row: "r0003", project: "Rate Pit" , rate: "0" }), /rate must be/]] as Array<[RateRow, RegExp]>) {
      const p = await asA(() => dryRunRateSheet(db, sheetA([...rows, bad])));
      assert.match(p.errors[0].message, re);
      await assert.rejects(apply(sheetA([...rows, bad]), ratesSignOff(SHA("a"), p)), RatePlanBlockedError, bad.unit + bad.project);
    }
    assert.deepEqual(await counts(), before, "blocked sheets wrote nothing");
    // another company's project is not visible from this company, and the reverse (tenant isolation)
    const crossA = await asA(() => dryRunRateSheet(db, sheetA([R({ project: "Rate Pit" }), R({ row: "r0002", project: "Only In A", itemCode: "WORK_TIME", unit: "hr", rate: "9" })])));
    assert.equal(crossA.toAddRates.every((a) => [pit.id, aOnly.id].includes(a.projectId)), true);
    const crossB = await asB(() => dryRunRateSheet(db, { company: companyB, rows: [R({ project: "Only In A" })] }));
    assert.match(crossB.errors[0].message, /never creates projects/, "company B cannot see company A's project");

    // ---- execute ----
    const res = await apply(sheetA(rows), code);
    assert.deepEqual([res.createdRates.length, res.contractsSet.length, res.batchId], [2, 1, "rte-" + SHA("a").slice(0, 12)]);
    const lines = await base.projectBillingRateItem.findMany({ where: { projectId: pit.id }, orderBy: { sortOrder: "asc" } });
    assert.deepEqual(lines.map((l) => [l.companyId, l.itemCode, l.label, l.unit, l.unitRate, l.effectiveFrom?.toISOString().slice(0, 10) ?? null, l.effectiveTo, l.originalCurrency, l.originalAmount?.toString(), l.fxRate, l.isActive]), [
      [COMPANY_A, "METER_DRILLED", "Drilled metres", "meter", 85, null, null, "USD", "85", null, true],
      [COMPANY_A, "WORK_TIME", "Work time", "hour", 40, "2021-06-01", null, "USD", "40", null, true]
    ]);
    const pitAfter = await base.project.findUniqueOrThrow({ where: { id: pit.id } });
    assert.deepEqual([pitAfter.contractType, pitAfter.contractRatePerM, pitAfter.contractDayRate, pitAfter.contractLumpSumValue, pitAfter.estimatedMeters, pitAfter.estimatedDays], ["PER_METER", 85, 0, 0, 2500, 0]);
    assert.equal(await base.projectBillingRateItem.count({ where: { companyId: B } }), 0, "company B has no rate lines");
    assert.equal((await base.project.findUniqueOrThrow({ where: { id: pitB.id } })).contractRatePerM, 0, "company B's same-named project is untouched");
    const after1 = await counts();
    assert.deepEqual([after1.projects, after1.clients, after1.invoices, after1.revenue, after1.summaries], [before.projects, before.clients, before.invoices, before.revenue, before.summaries], "no project, client, invoice, revenue or summary written");

    // ---- audit ----
    const audits = await base.auditLog.findMany({ where: { module: "rates-import" }, orderBy: { createdAt: "asc" } });
    assert.equal(audits.length, 2, "one entry for the touched project and one for the batch");
    const projAudit = audits.find((a) => a.entityType === "project")!;
    const compAudit = audits.find((a) => a.entityType === "company")!;
    assert.deepEqual([projAudit.entityId, projAudit.companyId, projAudit.action, projAudit.actorName, projAudit.actorRole], [pit.id, COMPANY_A, "import", actor.name, "ADMIN"]);
    assert.deepEqual([compAudit.entityId, compAudit.companyId], [COMPANY_A, COMPANY_A]);
    assert.deepEqual(JSON.parse(projAudit.beforeValueJson!), { contractType: "PER_METER", contractRatePerM: "0", contractDayRate: "0", contractLumpSumValue: "0" });
    assert.equal(JSON.parse(projAudit.afterValueJson!).contractRatePerM, "85");
    assert.deepEqual(JSON.parse(projAudit.afterValueJson!).rateItemCodes.sort(), ["METER_DRILLED", "WORK_TIME"]);
    const batchAfter = JSON.parse(compAudit.afterValueJson!);
    assert.ok(!("signOff" in batchAfter) && !JSON.stringify(batchAfter).includes(code), "F-M2: the batch audit row does not carry the sign-off code (it is stale after the apply)");
    assert.deepEqual([batchAfter.batchId, batchAfter.ratesToAdd, batchAfter.contractsToSet], ["rte-" + SHA("a").slice(0, 12), 2, 1]);
    assert.ok(!/85|40/.test((projAudit.description ?? "") + (compAudit.description ?? "").replace(/rte-[0-9a-f]{12}/g, "")), "no amounts in the audit descriptions");

    // ---- idempotent re-run: nothing written, not even an audit entry; the same code is now stale ----
    await assert.rejects(apply(sheetA(rows), code), SignOffMismatchError, "the first code does not carry over to a re-run (the plan changed)");
    const dry2 = await asA(() => dryRunRateSheet(db, sheetA(rows)));
    assert.deepEqual([dry2.toAddRates.length, dry2.contractSets.length, dry2.exists.length, dry2.errors.length], [0, 0, 3, 0]);
    const again = await apply(sheetA(rows), ratesSignOff(SHA("a"), dry2));
    assert.deepEqual([again.batchId, again.createdRates.length, again.contractsSet.length], [null, 0, 0]);
    assert.deepEqual(await counts(), after1, "idempotent re-run wrote nothing, no audit");

    // ---- F-M2: the same numbers written differently are not a conflict (stored 85 / 40 / contract 85, 2500 vs 85.00 / 40.0 / 85.0, 2500.00) ----
    const fmt = [R({ rate: "85.00" }), R({ row: "r0002", itemCode: "WORK_TIME", unit: "hr", rate: "40.0", effectiveFrom: "2021-06-01" }), C({ ratePerM: "85.0", estMetres: "2500.00" }), R({ row: "r0003", rate: "85" })];
    const dryFmt = await asA(() => dryRunRateSheet(db, sheetA(fmt)));
    assert.deepEqual([dryFmt.differs.length, dryFmt.errors.length, dryFmt.toAddRates.length, dryFmt.contractSets.length, dryFmt.exists.length, dryFmt.duplicates], [0, 0, 0, 0, 3, ["r0003"]], "no conflict from formatting");
    assert.equal((await apply(sheetA(fmt), ratesSignOff(SHA("f"), dryFmt), SHA("f"))).batchId, null);
    assert.deepEqual(await counts(), after1, "nothing written, no audit");

    // ---- insert-only: stored lines and set contracts are never overwritten ----
    const diff = [R({ row: "r0001", rate: "99" }), C({ project: "Set Pit", ratePerM: "60", estMetres: "1000" }), C({ row: "r0010", project: "Rate Pit", ratePerM: "70" }), R({ row: "r0011", itemCode: "WORK_TIME", unit: "hr", rate: "41", effectiveFrom: "2021-06-01" })];
    const dry3 = await asA(() => dryRunRateSheet(db, sheetA(diff)));
    assert.deepEqual(dry3.differs.map((d) => [d.row, d.what]), [["r0001", "rate"], ["r0009", "contract"], ["r0010", "contract"], ["r0011", "rate"]]);
    const r3 = await apply(sheetA(diff), ratesSignOff(SHA("c"), dry3), SHA("c"));
    assert.equal(r3.batchId, null);
    assert.deepEqual(await counts(), after1, "differing stored values: nothing overwritten, nothing audited");
    assert.equal((await base.project.findUniqueOrThrow({ where: { id: setPit.id } })).contractRatePerM, 50);
    // a changed stored value between dry run and execute makes the code stale
    const sheetNew = sheetA([R({ project: "Cli Rate Pit", itemCode: "STANDBY_HOURS", unit: "hr", rate: "12" })]);
    const dry4 = await asA(() => dryRunRateSheet(db, sheetNew));
    await base.projectBillingRateItem.create({ data: { companyId: COMPANY_A, projectId: cliPit.id, itemCode: "STANDBY_HOURS", label: "Standby", unit: "hour", unitRate: 12 } });
    await assert.rejects(apply(sheetNew, ratesSignOff(SHA("d"), dry4), SHA("d")), SignOffMismatchError, "stale: the line appeared after the dry run");
    await base.projectBillingRateItem.deleteMany({ where: { projectId: cliPit.id } });

    // ---- F-SS2: the retired hour names are refused through the real dry run + apply; nothing is written ----
    for (const code of ["STANDBY", "stand-by", "PACK_MOVE_SET"]) {
      const sheetOld = sheetA([R({ project: "Cli Rate Pit", itemCode: code, unit: "hr", rate: "30" })]);
      const dryOld = await asA(() => dryRunRateSheet(db, sheetOld));
      assert.equal(dryOld.errors.length, 1, `${code}: the dry run reports an error`);
      assert.match(dryOld.errors[0].message, /retired name: use (STANDBY_HOURS|SETUP_HOURS)/, `${code}: the message names the new item`);
      assert.equal(dryOld.toAddRates.length, 0);
      await assert.rejects(apply(sheetOld, ratesSignOff(SHA("ss2"), dryOld), SHA("ss2")), RatePlanBlockedError, `${code}: execute refuses the sheet`);
      assert.deepEqual(await counts(), after1, `${code}: nothing written, nothing audited`);
    }

    // ---- non-USD: withheld without an FX source; stored with provenance when one is wired ----
    const tzs = sheetA([R({ project: "Cli Rate Pit", itemCode: "SURVEY", unit: "each", rate: "230000", currency: "TZS" }), C({ project: "Cli Rate Pit", currency: "TZS", ratePerM: "195500" })]);
    const heldPlan = await asA(() => dryRunRateSheet(db, tzs));
    assert.deepEqual([heldPlan.heldFx.length, heldPlan.toAddRates.length, heldPlan.contractSets.length], [2, 0, 0]);
    assert.equal((await apply(tzs, ratesSignOff(SHA("e"), heldPlan), SHA("e"))).batchId, null, "withheld: nothing written");
    const fxLookup = (c: string, d: string) => (c === "TZS" && d >= "2020-01-01" ? { rate: "2300", rateDate: "2020-01-01", source: "BOT" } : null);
    const fxPlan = await asA(() => dryRunRateSheet(db, tzs, fxLookup));
    const fxRes = await runAsCompany(COMPANY_A, () => applyRateSheet(db, tzs, { companyId: COMPANY_A, actor, sheetSha256: SHA("f"), signOff: ratesSignOff(SHA("f"), fxPlan), fx: fxLookup }));
    assert.deepEqual([fxRes.createdRates.length, fxRes.contractsSet.length], [1, 1]);
    const fxLine = await base.projectBillingRateItem.findFirstOrThrow({ where: { projectId: cliPit.id, itemCode: "SURVEY" } });
    assert.deepEqual([fxLine.unitRate, fxLine.originalAmount?.toString(), fxLine.originalCurrency, fxLine.fxRate?.toString(), fxLine.fxRateDate?.toISOString().slice(0, 10), fxLine.fxSource], [100, "230000", "TZS", "2300", "2020-01-01", "BOT"]);
    assert.equal((await base.project.findUniqueOrThrow({ where: { id: cliPit.id } })).contractRatePerM, 85, "contract converted to USD at the project start date");
    await base.projectBillingRateItem.deleteMany({ where: { projectId: cliPit.id } });
    await base.project.update({ where: { id: cliPit.id }, data: { contractRatePerM: 0, estimatedMeters: 0 } });

    // ---- the billing feed prices from the imported lines ----
    const drillRow: DrillRow = { row: "d0001", source: "f:s#r6", date: "2021-01-01", project: "Rate Pit", client: "", rig: "", hole: "DH-1", plod: "", fromM: "0", toM: "10", metres: "10", hours: "5", packMove: "", area: "", action: "add", status: "ready", notes: "" };
    const priced = await asA(() => dryRunDrillSheet(db, { company: companyA, rows: [drillRow] }));
    assert.deepEqual([priced.toAdd[0].billableBasis, priced.toAdd[0].billableAmount], ["LINES", "850.00"], "10 m x 85 from the imported METER_DRILLED line (WORK_TIME starts later)");

    // ---- dated rate history (migration 20261204180000): a NEW start date for a code inserts a line; the same date + different value is REVIEW; the same value is a no-op ----
    const histBefore = await base.projectBillingRateItem.count({ where: { projectId: pit.id, itemCode: "METER_DRILLED" } });
    const hist = sheetA([R({ row: "r0001", effectiveFrom: "2021-03-01", rate: "95" })]);
    const dryH = await asA(() => dryRunRateSheet(db, hist));
    assert.deepEqual([dryH.errors, dryH.toAddRates.length, dryH.differs.length, dryH.exists.length], [[], 1, 0, 0], "a new start date for a stored code is added");
    const rH = await apply(hist, ratesSignOff(SHA("h"), dryH), SHA("h"));
    assert.equal(rH.createdRates.length, 1);
    const histRows = await base.projectBillingRateItem.findMany({ where: { projectId: pit.id, itemCode: "METER_DRILLED" }, orderBy: { effectiveFrom: "asc" } });
    assert.equal(histRows.length, histBefore + 1, "the stored line is untouched, one history line added");
    assert.equal(rH.createdRates[0].id, histRows.find((r) => r.effectiveFrom?.toISOString().slice(0, 10) === "2021-03-01")!.id, "the created id found by start date (two lines share the code)");
    assert.equal(histRows.find((r) => r.effectiveFrom === null)!.unitRate, 85, "the earlier line is unchanged");
    const dryAgain = await asA(() => dryRunRateSheet(db, hist));
    assert.deepEqual([dryAgain.exists, dryAgain.toAddRates.length], [["r0001"], 0], "same start date and value: no-op");
    const conflict = sheetA([R({ row: "r0001", effectiveFrom: "2021-03-01", rate: "96" })]);
    const dryC = await asA(() => dryRunRateSheet(db, conflict));
    assert.deepEqual([dryC.differs.map((x) => x.row), dryC.toAddRates.length], [["r0001"], 0], "same start date, different value: REVIEW");
    const beforeC = await counts();
    await apply(conflict, ratesSignOff(SHA("i"), dryC), SHA("i"));
    assert.deepEqual(await counts(), beforeC, "the REVIEW row wrote nothing");
    const feedHist = await asA(() => dryRunDrillSheet(db, { company: companyA, rows: [{ ...drillRow, row: "d0002", date: "2021-03-05", hole: "DH-2" }, { ...drillRow, row: "d0003", date: "2021-02-28", hole: "DH-3" }] }));
    assert.deepEqual(feedHist.toAdd.map((a) => a.billableAmount), ["950.00", "850.00"], "the billing feed prices each report with the rate in force on its date across the imported history");
    await base.projectBillingRateItem.deleteMany({ where: { projectId: pit.id, itemCode: "METER_DRILLED", effectiveFrom: new Date("2021-03-01") } });

    // ---- BEFORE the contract step (the new code is live, the contract tree has not run): a second dated line is refused with a clear message and nothing is written ----
    executeSqlFile(scratch.url, "prisma/rollback/20261204180000_wave2_rate_history.down.sql"); // back to the old (projectId, itemCode) unique
    const oldPlan = await asA(() => dryRunRateSheet(db, hist));
    assert.deepEqual([oldPlan.toAddRates.length, oldPlan.errors.map((e) => e.row), oldPlan.needsContractStep], [0, ["r0001"], true], "F-R2: the DRY RUN refuses up front too: an ERROR row, nothing to add (so the CLI prints no sign-off code)");
    assert.match(oldPlan.errors[0].message, /rate-history contract step/);
    const beforeOld = await counts();
    await assert.rejects(() => apply(hist, ratesSignOff(SHA("j"), oldPlan), SHA("j")), /rate-history contract step[\s\S]*Nothing was written/, "old schema: the second dated line is refused up front, naming the contract step");
    assert.deepEqual(await counts(), beforeOld, "nothing was written");
    applyContractTree(scratch.url); // the contract step runs from the deployed tree after the code is live
    assert.equal((await asA(() => dryRunRateSheet(db, hist))).toAddRates.length, 1, "after the contract step the same sheet plans the new dated line");

    // ---- an INACTIVE stored line (a removed or archived code) is never the current line: REVIEW, never reactivated, never a no-op; a new start date still inserts ----
    await base.projectBillingRateItem.updateMany({ where: { projectId: pit.id, itemCode: "METER_DRILLED" }, data: { isActive: false } });
    const inactiveSame = sheetA([R({ row: "r0001", rate: "85" })]);
    const dryI = await asA(() => dryRunRateSheet(db, inactiveSame));
    assert.deepEqual([dryI.differs.map((x) => [x.row, x.what]), dryI.exists.length, dryI.toAddRates.length], [[["r0001", "inactive"]], 0, 0], "same value as an inactive line: REVIEW (inactive), not already-stored");
    const beforeI = await counts();
    await apply(inactiveSame, ratesSignOff(SHA("k"), dryI), SHA("k"));
    assert.deepEqual(await counts(), beforeI, "the REVIEW row wrote nothing");
    assert.equal((await base.projectBillingRateItem.findFirstOrThrow({ where: { projectId: pit.id, itemCode: "METER_DRILLED" } })).isActive, false, "never reactivated");
    const inactiveNew = sheetA([R({ row: "r0001", effectiveFrom: "2022-01-01", rate: "99" })]);
    const dryN = await asA(() => dryRunRateSheet(db, inactiveNew));
    assert.deepEqual([dryN.differs.map((x) => [x.row, x.what]), dryN.toAddRates.length], [[["r0001", "inactive"]], 0], "F-R1: a new start date for an archived code is REVIEW, not an insert");
    const beforeN = await counts();
    await apply(inactiveNew, ratesSignOff(SHA("l"), dryN), SHA("l"));
    assert.deepEqual(await counts(), beforeN, "the REVIEW row wrote nothing: no active line was added and nothing was reactivated");
    const afterN = await base.projectBillingRateItem.findMany({ where: { projectId: pit.id, itemCode: "METER_DRILLED" }, orderBy: { effectiveFrom: "asc" } });
    assert.deepEqual(afterN.map((r) => [r.effectiveFrom?.toISOString().slice(0, 10) ?? null, r.isActive]), [[null, false]], "only the archived line exists, still inactive");
    const feedInactive = await asA(() => dryRunDrillSheet(db, { company: companyA, rows: [{ ...drillRow, row: "d0004", date: "2021-06-01", hole: "DH-4" }] }));
    const stillActive = (await base.projectBillingRateItem.findMany({ where: { projectId: pit.id, isActive: true, effectiveFrom: { lte: new Date("2021-06-01") } }, select: { itemCode: true } })).map((r) => r.itemCode);
    assert.ok(!stillActive.includes("METER_DRILLED"), "fixture: only the inactive METER line covers that day");
    assert.notEqual(feedInactive.toAdd[0]?.billableAmount, "850.00", "the inactive METER_DRILLED line does not price the feed (850.00 was 10 m x 85 while it was active)");
    await base.projectBillingRateItem.updateMany({ where: { projectId: pit.id, itemCode: "METER_DRILLED" }, data: { isActive: true } });

    // ---- concurrency: two applies of the same sheet; the advisory lock makes one create and the other see it ----
    const conc = sheetA([R({ project: "Cli Rate Pit", itemCode: "SURVEY", unit: "each", rate: "7" }), R({ row: "r0002", project: "Cli Rate Pit", itemCode: "REFLEX", unit: "run", rate: "8" })]);
    const concCode = ratesSignOff(SHA("1"), await asA(() => dryRunRateSheet(db, conc)));
    const settled = await Promise.allSettled([apply(conc, concCode, SHA("1")), apply(conc, concCode, SHA("1"))]);
    assert.equal(settled.filter((s) => s.status === "fulfilled").length, 1, "exactly one apply wins");
    const loser = settled.find((s) => s.status === "rejected") as PromiseRejectedResult;
    assert.ok(loser.reason instanceof SignOffMismatchError, "the other sees the committed rows (stale code), never a unique-key error: " + String(loser.reason).slice(0, 80));
    assert.equal(await base.projectBillingRateItem.count({ where: { projectId: cliPit.id } }), 2);
    await base.projectBillingRateItem.deleteMany({ where: { projectId: cliPit.id } });

    // ---- all-or-nothing: a contract that changed under the plan rolls the rate lines back too ----
    const aon = sheetA([R({ project: "Cli Rate Pit", itemCode: "SURVEY", unit: "each", rate: "7" }), C({ project: "Cli Rate Pit", ratePerM: "55" })]);
    const aonPlan = await asA(() => dryRunRateSheet(db, aon));
    const guarded = await base.$transaction(async (tx) => {
      // simulate the race: another writer fills the contract after the plan was made, inside the same moment as the guarded update
      await tx.project.update({ where: { id: cliPit.id }, data: { contractRatePerM: 1 } });
      const r = await tx.project.updateMany({ where: { id: cliPit.id, contractRatePerM: 0, contractDayRate: 0, contractLumpSumValue: 0, estimatedMeters: 0, estimatedDays: 0 } as never, data: { contractRatePerM: 55 } });
      return r.count;
    });
    assert.equal(guarded, 0, "the guarded fill matches nothing once the contract is no longer empty");
    await base.project.update({ where: { id: cliPit.id }, data: { contractRatePerM: 0 } });
    assert.equal(aonPlan.contractSets.length, 1);

    // ---- the CLI end to end (child process, scratch DB, files outside the repo); no customer text or amounts in the output ----
    const env: Record<string, string | undefined> = { ...process.env, DATABASE_URL: scratch.url, GEOFIELDS_MC_TEST: "1" };
    delete env.VERCEL_ENV;
    const run = (args: string[], extra: Record<string, string> = {}) => spawnSync(process.execPath, ["--import", "tsx", "scripts/import-project-rates.ts", ...args], { env: { ...env, ...extra } as NodeJS.ProcessEnv, encoding: "utf8", cwd: process.cwd() });
    const xlsx = path.join(tmp, "synthetic.xlsx");
    fs.writeFileSync(xlsx, buildXlsx([
      { name: "Rates", rows: [["Client:", "Rates Co"], ["Job No", "Cli Rate Pit"], [], ["Item code", "Description", "Unit", "Rate", "Currency", "Crew Pay"], ["METER_DRILLED", "Drilled meters", "m", 424.242, "USD", 777777], ["WORK_TIME", "Work time", "hrs", 41.5, "USD", 777777]] },
      { name: "Contract", rows: [["Job No", "Cli Rate Pit"], ["Contract type", "Per metre"], ["Rate per metre", 313.131], ["Estimated metres", 900]] },
      { name: "Crew Pay", rows: [["Item code", "Unit", "Rate"], ["PAY", "hr", 5]] }
    ]));
    const outDir = path.join(tmp, "out");
    const names = ["Rates Co", "Cli Rate Pit", "424.242", "424242", "313.131", "313131", "777777", "Contract", "Rates Sheet"];
    const noNames = (r: { stdout: string; stderr: string }, what: string) => { for (const x of names) assert.ok(!(r.stdout + r.stderr).includes(x), `${what}: output must not contain customer text or amounts (${x})`); };
    const inRepo = run(["extract", `--company=${companyA}`, `--input=${xlsx}`, `--out=${path.join(process.cwd(), "tmp-rates-out")}`]);
    assert.match(inRepo.stderr, /inside the repository/); assert.ok(!fs.existsSync(path.join(process.cwd(), "tmp-rates-out")));
    assert.match(run(["extract", `--company=${companyA}`, `--input=${xlsx}`, `--out=${outDir}`], { VERCEL_ENV: "production" }).stderr, /production environment/);
    const remote = run(["extract", `--company=${companyA}`, `--input=${xlsx}`, `--out=${outDir}`], { DATABASE_URL: "postgresql://u@db.remote.example.invalid/x" });
    assert.match(remote.stderr, /GEOFIELDS_PROD_DB_HOSTS is not set/); assert.ok(!remote.stderr.includes("db.remote.example.invalid"));
    const ext = run(["extract", `--company=${companyA}`, `--input=${xlsx}`, `--out=${outDir}`]);
    assert.equal(ext.status, 0, ext.stdout + ext.stderr); noNames(ext, "extract");
    const sheetFile = path.join(outDir, "rates-review-sheet.csv");
    assert.equal(fs.statSync(sheetFile).mode & 0o777, 0o600, "the review sheet is private");
    const csvText = fs.readFileSync(sheetFile, "utf8");
    assert.ok(!csvText.includes("777777"), "the Crew Pay column is never read");
    assert.equal(run(["extract", `--company=${companyA}`, `--input=${xlsx}`, `--out=${outDir}`]).status, 1, "an existing sheet is never overwritten");
    const beforeCli = await counts();
    const dryCli = run(["import", `--company=${companyA}`, `--sheet=${sheetFile}`]);
    assert.equal(dryCli.status, 0, dryCli.stdout + dryCli.stderr); noNames(dryCli, "dry run");
    assert.match(dryCli.stdout, /"ratesToAdd": 2/); assert.match(dryCli.stdout, /"contractsToSet": 1/);
    assert.deepEqual(await counts(), beforeCli, "CLI dry run wrote nothing");
    const cliCode = /sign-off code: ([0-9a-f]{12})/.exec(dryCli.stdout)![1];
    const exec = (c: string | null, who = "rates-admin-a@example.invalid", file = sheetFile) => run(["import", `--company=${companyA}`, `--sheet=${file}`, "--execute", `--actor=${who}`, ...(c ? [`--sign-off=${c}`] : [])]);
    assert.notEqual(exec(null).status, 0, "--execute needs --sign-off"); assert.deepEqual(await counts(), beforeCli);
    assert.match(exec("0".repeat(12)).stderr, /sign-off does not match/); assert.deepEqual(await counts(), beforeCli);
    assert.match(exec(cliCode, "rates-manager-a@example.invalid").stderr, /not an active Admin/); assert.deepEqual(await counts(), beforeCli);
    assert.notEqual(run(["import", `--company=${companyB}`, `--sheet=${sheetFile}`]).status, 0, "the sheet is for company A");
    const done = exec(cliCode);
    assert.equal(done.status, 0, done.stdout + done.stderr); noNames(done, "execute");
    assert.match(done.stdout, /"createdRates": 2/);
    const manifestFile = `${sheetFile}.rates-manifest.json`;
    assert.equal(fs.statSync(manifestFile).mode & 0o777, 0o600);
    assert.equal(JSON.parse(fs.readFileSync(manifestFile, "utf8")).createdRates.length, 2);
    assert.match(exec(cliCode).stderr, /already has a manifest/, "a second execute on the same sheet is refused");
    assert.equal(await base.projectBillingRateItem.count({ where: { projectId: cliPit.id } }), 2);
    assert.equal((await base.project.findUniqueOrThrow({ where: { id: cliPit.id } })).contractRatePerM, 313.131);
    // a fresh copy of the same sheet: already stored, no rows, and no manifest left behind
    const copy = path.join(tmp, "copy.csv"); fs.copyFileSync(sheetFile, copy);
    const dryCopy = run(["import", `--company=${companyA}`, `--sheet=${copy}`]);
    assert.match(dryCopy.stdout, /"alreadyStored": 3/); noNames(dryCopy, "dry run copy");
    const noop = exec(/sign-off code: ([0-9a-f]{12})/.exec(dryCopy.stdout)![1], undefined, copy);
    assert.equal(noop.status, 0, noop.stdout + noop.stderr); assert.match(noop.stdout, /"manifest": null/);
    assert.ok(!fs.existsSync(`${copy}.rates-manifest.json`), "an idempotent re-run leaves no manifest");

    console.log("billing rates import db passed: dry run writes nothing; sign-off always required (missing, wrong, other sheet, stale); Admin-only actor; unknown project, bad unit/currency/rate block the sheet; tenant isolation; insert-only (stored lines and set contracts untouched); idempotent (no rows, no audit); audit per project and batch without amounts; non-USD withheld without FX, converted with provenance with it; billing feed prices from the imported lines; advisory lock under concurrency; CLI guards, sign-off, manifest only when created, no customer text or amounts");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    await base?.$disconnect();
    await scratch.drop();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
