// Post-launch: pack / move / set-up hours and standby hours are billed automatically from the daily drilling report, on a real Postgres, SYNTHETIC data only.
// Covers: the expand migration (columns, CHECK, safe re-run, re-runnable rollback), priced on the report date, a missing rate goes to REVIEW (stored flags, audit, list),
// a rate change mid-project (reports either side of the effective date price at their own rate; a later rate edit never re-prices a stored report), edit/PATCH rules,
// invalid input, tenant isolation, costs OFF (hours stay visible, money and rates do not), and unchanged G1/G2 gates. The DB is the disposable one the runner gives this test.
import assert from "node:assert/strict";
import fs from "node:fs";
import { PrismaClient } from "@prisma/client";

import * as costRoute from "../src/app/api/admin/cost-visibility/route";
import * as auditLogs from "../src/app/api/audit-logs/route";
import * as reports from "../src/app/api/drilling-reports/route";
import * as reportById from "../src/app/api/drilling-reports/[reportId]/route";
import * as spendingDetail from "../src/app/api/spending/drilling-reports/[reportId]/route";
import * as projectsApi from "../src/app/api/projects/route";
import * as spendingSummary from "../src/app/api/spending/summary/route";
import { applyContractTree, contractTenantTables, evaluateGates } from "./lib/contract-migrations";
import { assertMcTestDatabaseUrl, executeSqlFile } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const B = "cmp_setupbill_b";
const MIG = "20261206153000_post_launch_setup_standby_billing";
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const M = (n: number) => ({ itemCode: "METER_DRILLED", unit: "meter", quantity: n });
const d = (s: string) => new Date(s);

async function main() {
  assertMcTestDatabaseUrl();
  const url = process.env.DATABASE_URL!;
  const base = new PrismaClient();
  try {
    // ---- the migration: two columns, a CHECK, defaults keep old rows meaning "no set-up hours / nothing to review" ----
    const cols = await base.$queryRawUnsafe<Array<{ column_name: string; data_type: string; is_nullable: string; column_default: string | null }>>(
      `SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'DrillReport' AND table_schema = current_schema() AND column_name IN ('setupHours', 'billingReview') ORDER BY column_name`);
    assert.deepEqual(cols.map((c) => [c.column_name, c.data_type, c.is_nullable]), [["billingReview", "jsonb", "YES"], ["setupHours", "double precision", "NO"]]);
    assert.equal(cols.find((c) => c.column_name === "setupHours")!.column_default, "0");
    const chk = await base.$queryRawUnsafe<Array<{ convalidated: boolean }>>(`SELECT convalidated FROM pg_constraint WHERE conname = 'DrillReport_setupHours_check'`);
    assert.deepEqual(chk, [{ convalidated: true }], "the CHECK exists and is validated");
    applyContractTree(url); // dated rate history (several lines per code) is a contract step

    const fx = memberFixtures(base);
    await fx.company(B, "SetupBill B");
    const admin = await fx.member(COMPANY_A, "sb-admin", "ADMIN");
    const manager = await fx.member(COMPANY_A, "sb-manager", "MANAGER");
    const adminB = await fx.member(B, "sb-admin-b", "ADMIN");
    const call = async (who: string, path: string, h: (r: never, c: never) => Promise<Response>, ctx: unknown = {}, method = "GET", body?: unknown) =>
      fx.json(h(fx.req(path, await fx.token(who), method, body) as never, ctx as never));

    // ---- fixtures: project A (start 2020-01-01) with a rate history; project P2 with no set-up rate; company B twin with very different rates ----
    const client = await base.client.create({ data: { companyId: COMPANY_A, name: "SB Co" } });
    const rig = await base.rig.create({ data: { companyId: COMPANY_A, rigCode: "SB-RIG", model: "m", serialNumber: "sb-1", status: "ACTIVE" } as never });
    const mkProject = (companyId: string, clientId: string, rigId: string, name: string) => base.project.create({ data: { companyId, clientId, name, location: "L", startDate: d("2020-01-01"), status: "ACTIVE", assignedRigId: rigId, contractRatePerM: 7.77 } as never });
    const card = (companyId: string, projectId: string, o: Record<string, unknown>) => base.projectBillingRateItem.create({ data: { companyId, projectId, label: String(o.itemCode), unit: "hour", ...o } as never });
    const project = await mkProject(COMPANY_A, client.id, rig.id, "SB Pit");
    await card(COMPANY_A, project.id, { itemCode: "METER_DRILLED", unit: "meter", unitRate: 100, sortOrder: 10 });
    const setupOld = await card(COMPANY_A, project.id, { itemCode: "SETUP_HOURS", unitRate: 50, sortOrder: 45 }); // from the project start
    await card(COMPANY_A, project.id, { itemCode: "SETUP_HOURS", unitRate: 60, effectiveFrom: d("2026-04-01"), sortOrder: 45 });
    await card(COMPANY_A, project.id, { itemCode: "STANDBY_HOURS", unitRate: 30.25, sortOrder: 50 });
    await card(COMPANY_A, project.id, { itemCode: "STANDBY_HOURS", unitRate: 36, effectiveFrom: d("2026-04-01"), sortOrder: 50 });
    const project2 = await mkProject(COMPANY_A, client.id, rig.id, "SB Pit 2 (no set-up rate)");
    await card(COMPANY_A, project2.id, { itemCode: "METER_DRILLED", unit: "meter", unitRate: 100, sortOrder: 10 });
    await card(COMPANY_A, project2.id, { itemCode: "STANDBY_HOURS", unitRate: 20, sortOrder: 50 });
    const projectC = await mkProject(COMPANY_A, client.id, rig.id, "SB Pit C (contract only, no rate card)");
    const clientB = await base.client.create({ data: { companyId: B, name: "SB Co B" } });
    const rigB = await base.rig.create({ data: { companyId: B, rigCode: "SB-RIG-B", model: "m", serialNumber: "sb-b", status: "ACTIVE" } as never });
    const projectB = await mkProject(B, clientB.id, rigB.id, "SB Pit");
    await card(B, projectB.id, { itemCode: "SETUP_HOURS", unitRate: 999, sortOrder: 45 });
    await card(B, projectB.id, { itemCode: "STANDBY_HOURS", unitRate: 777, sortOrder: 50 });

    let hole = 0;
    const body = (o: Record<string, unknown>) => ({ date: "2026-03-15", projectId: project.id, rigId: rig.id, holeNumber: `SB-H${++hole}`, areaLocation: "North", fromMeter: 0, toMeter: 0, totalMetersDrilled: 0, workHours: 5, shift: "DAY", ...o });
    const row = (id: string) => base.drillReport.findUniqueOrThrow({ where: { id }, include: { billableLines: { orderBy: { itemCode: "asc" } } } });
    const create = async (o: Record<string, unknown>, who = admin.id) => {
      const res = await call(who, "/api/drilling-reports", reports.POST as never, {}, "POST", body(o));
      assert.equal(res.status, 201, JSON.stringify(res.body).slice(0, 400));
      return res.body!.data.id as string;
    };
    const patch = (id: string, o: Record<string, unknown>, who = admin.id) => call(who, `/api/drilling-reports/${id}`, reportById.PATCH as never, fx.params({ reportId: id }), "PATCH", o);
    const linesOf = (r: { billableLines: Array<{ itemCode: string; unit: string; quantity: number }> }) => r.billableLines.map((l) => [l.itemCode, l.unit, l.quantity]);

    // ---- priced: hours x the rate in force on the report date; the hours are recorded; no billable line was sent by the client ----
    const a1 = await create({ setupHours: 2, standbyHours: 3, billableLines: [] });
    let r = await row(a1);
    assert.equal(r.setupHours, 2);
    assert.equal(r.standbyHours, 3);
    assert.equal(r.billableAmount, 190.75, "2 h x 50 + 3 h x 30.25");
    assert.deepEqual(linesOf(r), [["SETUP_HOURS", "hour", 2], ["STANDBY_HOURS", "hour", 3]], "the server stored the derived lines");
    assert.equal(r.billingReview, null, "nothing to review");
    const audit1 = JSON.parse((await base.auditLog.findFirstOrThrow({ where: { entityType: "drilling_report", entityId: a1, action: "create" } })).afterValueJson!);
    assert.deepEqual([audit1.billableBasis, audit1.unpriced], ["LINES", { noRate: [], unitMismatch: [], held: [] }]);
    // the guided UI also sends its own SETUP_HOURS / STANDBY_HOURS lines (with a stale quantity): the report's hours win
    const a2 = await create({ setupHours: 1, standbyHours: 1, billableLines: [{ itemCode: "STANDBY_HOURS", unit: "hour", quantity: 99 }, { itemCode: "SETUP_HOURS", unit: "hour", quantity: 99 }] });
    assert.equal((await row(a2)).billableAmount, 80.25, "1 h x 50 + 1 h x 30.25: a client line cannot disagree with the report's hours");
    // metres and hours together; and no billableLines field at all (an API caller): the legacy contract fallback bills the metres, the hours still bill
    const a3 = await create({ toMeter: 10, totalMetersDrilled: 10, setupHours: 2, billableLines: [M(10)] });
    assert.equal((await row(a3)).billableAmount, 1100, "10 m x 100 + 2 h x 50");
    const a4 = await create({ toMeter: 10, totalMetersDrilled: 10, setupHours: 2 });
    r = await row(a4);
    assert.equal(r.billableAmount, 177.7, "no lines sent: 10 m x contract 7.77 + 2 h x 50");
    assert.deepEqual(linesOf(r), [["SETUP_HOURS", "hour", 2]]);
    const a5 = await create({ toMeter: 10, totalMetersDrilled: 10 });
    assert.equal((await row(a5)).billableAmount, 77.7, "no hours: the legacy fallback exactly as before");
    // explicit line with 0 recorded hours: honoured as before (unchanged API behaviour)
    const a6 = await create({ standbyHours: 0, billableLines: [{ itemCode: "STANDBY_HOURS", unit: "hour", quantity: 2 }] });
    assert.equal((await row(a6)).billableAmount, 60.5);

    // ---- a missing rate goes to REVIEW: never a silent 0, never another project's / date's / the contract rate ----
    const m1 = await create({ projectId: project2.id, setupHours: 2, standbyHours: 1, toMeter: 10, totalMetersDrilled: 10, billableLines: [M(10)] });
    r = await row(m1);
    assert.equal(r.billableAmount, 1020, "10 m x 100 + 1 h x 20; the set-up hours have no rate on this project and are NOT priced");
    assert.deepEqual(r.billingReview, { noRate: ["SETUP_HOURS"], unitMismatch: [], held: [] }, "the flag is stored with the report");
    assert.deepEqual(linesOf(r), [["METER_DRILLED", "meter", 10], ["STANDBY_HOURS", "hour", 1]], "an unpriced line is not stored as if it had been billed");
    const m1Audit = JSON.parse((await base.auditLog.findFirstOrThrow({ where: { entityType: "drilling_report", entityId: m1, action: "create" } })).afterValueJson!);
    assert.deepEqual(m1Audit.unpriced.noRate, ["SETUP_HOURS"], "audit carries the review flag");
    const list1 = await call(admin.id, "/api/drilling-reports", reports.GET as never);
    const m1Row = (list1.body!.data as Json[]).find((x) => x.id === m1)!;
    assert.deepEqual(m1Row.unpriced, { noRate: ["SETUP_HOURS"], unitMismatch: [], held: [] }, "the list shows the REVIEW flag on every later read");
    assert.equal((list1.body!.data as Json[]).find((x) => x.id === a1)!.unpriced, undefined, "a clean report has no flag");
    // contract-only project (no rate card): metres bill by the contract rate, the hours are flagged (never priced at the contract rate)
    const c1 = await create({ projectId: projectC.id, toMeter: 10, totalMetersDrilled: 10, setupHours: 2, standbyHours: 3 });
    r = await row(c1);
    assert.deepEqual([r.billableAmount, r.billingReview], [77.7, { noRate: ["SETUP_HOURS", "STANDBY_HOURS"], unitMismatch: [], held: [] }]);
    // hours but only for a date before the rate starts / no rate in force that day: STANDBY_HOURS in project 2 is fine, a dated-later rate is REVIEW
    const lateRate = await card(COMPANY_A, project2.id, { itemCode: "SETUP_HOURS", unitRate: 70, effectiveFrom: d("2026-06-01"), sortOrder: 45 });
    const m2 = await create({ projectId: project2.id, date: "2026-05-31", setupHours: 1 });
    assert.deepEqual([(await row(m2)).billableAmount, (await row(m2)).billingReview], [0, { noRate: ["SETUP_HOURS"], unitMismatch: [], held: [] }], "starts the next day: not in force, REVIEW");
    const m3 = await create({ projectId: project2.id, date: "2026-06-01", setupHours: 1 });
    assert.deepEqual([(await row(m3)).billableAmount, (await row(m3)).billingReview], [70, null], "in force from its start day");
    // the rate arrives later: an edit of the report prices it and clears the flag; the stored amount of OTHER reports never changes
    await card(COMPANY_A, project2.id, { itemCode: "SETUP_HOURS", unitRate: 45, sortOrder: 45 }); // from project start
    assert.equal((await row(m2)).billableAmount, 0, "a rate-card edit never re-prices a stored report");
    const pm2 = await patch(m2, body({ projectId: project2.id, holeNumber: (await row(m2)).holeNumber, date: "2026-05-31", setupHours: 1 }));
    assert.equal(pm2.status, 200, JSON.stringify(pm2.body).slice(0, 300));
    r = await row(m2);
    assert.deepEqual([r.billableAmount, r.billingReview], [45, null], "re-saved: priced at the rate in force that day, flag cleared");
    // an inactive line never prices
    await base.projectBillingRateItem.update({ where: { id: lateRate.id }, data: { isActive: false } });
    const m4 = await create({ projectId: project2.id, date: "2026-06-15", setupHours: 1 });
    assert.equal((await row(m4)).billableAmount, 45, "the inactive 70 line is skipped; the project-start 45 line is the one in force");
    // a rate in another unit is a unit-mismatch REVIEW, never priced as hours
    const dayRate = await card(COMPANY_A, project2.id, { itemCode: "STANDBY_HOURS", unit: "day", unitRate: 500, effectiveFrom: d("2026-07-01"), sortOrder: 50 });
    const m5 = await create({ projectId: project2.id, date: "2026-07-01", standbyHours: 4 });
    assert.deepEqual([(await row(m5)).billableAmount, (await row(m5)).billingReview], [0, { noRate: [], unitMismatch: ["STANDBY_HOURS"], held: [] }]);
    assert.equal(dayRate.unit, "day");

    // ---- rate change mid-project: each report prices at the rate in force on ITS date ----
    const before = await create({ date: "2026-03-31", setupHours: 2, standbyHours: 3 });
    const onDay = await create({ date: "2026-04-01", setupHours: 2, standbyHours: 3 });
    const after = await create({ date: "2026-12-31", setupHours: 2, standbyHours: 3 });
    assert.deepEqual([(await row(before)).billableAmount, (await row(onDay)).billableAmount, (await row(after)).billableAmount], [190.75, 228, 228], "2x50+3x30.25 | 2x60+3x36 | 2x60+3x36");
    // a rate edit afterwards does not move a stored report
    await base.projectBillingRateItem.update({ where: { id: setupOld.id }, data: { unitRate: 55 } });
    assert.equal((await row(before)).billableAmount, 190.75, "stored amount is the truth");
    // editing the report re-prices it with the rate in force on its (new) date
    const moved = await patch(before, body({ holeNumber: (await row(before)).holeNumber, date: "2026-04-01", setupHours: 2, standbyHours: 3 }));
    assert.equal(moved.status, 200, JSON.stringify(moved.body).slice(0, 300));
    assert.equal((await row(before)).billableAmount, 228, "moved to the day the new rates start");
    const movedBack = await patch(before, body({ holeNumber: (await row(before)).holeNumber, date: "2026-03-31", setupHours: 2, standbyHours: 3 }));
    assert.equal(movedBack.status, 200);
    assert.equal((await row(before)).billableAmount, 200.75, "back before the change: 2 h x 55 (edited old rate) + 3 h x 30.25");

    // ---- PATCH rules: no setupHours keeps the stored hours; no billableLines still bills the hours; the summary reads the stored amounts ----
    const keep = await create({ setupHours: 2, standbyHours: 1, date: "2026-04-02" });
    const k1 = await patch(keep, body({ holeNumber: (await row(keep)).holeNumber, date: "2026-04-02", standbyHours: 2 })); // no setupHours, no billableLines
    assert.equal(k1.status, 200, JSON.stringify(k1.body).slice(0, 300));
    r = await row(keep);
    assert.equal(r.setupHours, 2, "an old client that does not send setupHours does not reset it");
    assert.equal(r.billableAmount, 192, "2 h x 60 + 2 h x 36: standby re-derived from the new hours although no lines were sent");
    assert.deepEqual(linesOf(r), [["SETUP_HOURS", "hour", 2], ["STANDBY_HOURS", "hour", 2]]);
    const k2 = await patch(keep, body({ holeNumber: r.holeNumber, date: "2026-04-02", setupHours: 0, standbyHours: 2 }));
    assert.equal((await row(keep)).setupHours, 0, "an explicit 0 clears the hours");
    assert.equal((await row(keep)).billableAmount, 72, "only standby remains");
    assert.equal(k2.status, 200);
    await base.drillReport.updateMany({ where: { projectId: project.id }, data: { approvalStatus: "APPROVED", approvedAt: new Date(), approvedById: admin.id } });
    const summary = await call(admin.id, `/api/spending/summary?projectId=${project.id}`, spendingSummary.GET as never);
    assert.equal(summary.status, 200, JSON.stringify(summary.body).slice(0, 300));
    const stored = await base.drillReport.aggregate({ where: { projectId: project.id }, _sum: { billableAmount: true } });
    const breakdown = summary.body!.revenueBreakdown as Json[];
    const codes = new Set(breakdown.map((x) => x.itemCode));
    assert.ok(codes.has("SETUP_HOURS") && codes.has("STANDBY_HOURS"), `the revenue breakdown lists the new lines: ${[...codes].join(",")}`);
    // (a STORED_ADJUSTMENT row is expected here: the contract-fallback reports a4/a5 have no line that can carry their stored amount)
    assert.equal(summary.body!.totals.income, Number(stored._sum.billableAmount!.toFixed(2)), "income is the stored amounts");
    assert.equal(Number(breakdown.reduce((sum, x) => sum + x.revenue, 0).toFixed(2)), summary.body!.totals.income, "the breakdown adds up to the total");

    // ---- invalid input is refused, never silently 0 (blank/null is 0 on purpose: F-SS4, below) ----
    for (const bad of [-1, "abc", 100000]) {
      const res = await call(admin.id, "/api/drilling-reports", reports.POST as never, {}, "POST", body({ setupHours: bad }));
      assert.equal(res.status, 400, `setupHours ${String(bad)}`);
      assert.match(String(res.body!.message), /Set-up hours/);
    }
    const fresh = await create({ setupHours: 1 });
    assert.equal((await patch(fresh, body({ holeNumber: (await row(fresh)).holeNumber, setupHours: -3 }))).status, 400, "PATCH refuses invalid set-up hours too");
    assert.equal((await row(fresh)).setupHours, 1, "and keeps the stored hours");
    await assert.rejects(base.drillReport.update({ where: { id: fresh }, data: { setupHours: -1 } }), /check|constraint|DrillReport_setupHours_check/i, "the database refuses negative hours too");

    // ---- tenant isolation: company B's rates are its own; A's reports never see them ----
    const rB = await call(adminB.id, "/api/drilling-reports", reports.POST as never, {}, "POST", { ...body({ setupHours: 1, standbyHours: 1 }), projectId: projectB.id, rigId: rigB.id });
    assert.equal(rB.status, 201, JSON.stringify(rB.body).slice(0, 300));
    assert.equal((await row(rB.body!.data.id)).billableAmount, 1776, "B: 1 x 999 + 1 x 777");
    assert.equal((await row(a1)).billableAmount, 190.75, "A is unaffected");
    const crossProject = await call(admin.id, "/api/drilling-reports", reports.POST as never, {}, "POST", { ...body({ setupHours: 1 }), projectId: projectB.id, rigId: rigB.id });
    assert.ok([400, 404].includes(crossProject.status), `A cannot report on B's project (${crossProject.status})`);
    const listB = await call(adminB.id, "/api/drilling-reports", reports.GET as never);
    assert.deepEqual((listB.body!.data as Json[]).map((x) => x.id), [rB.body!.data.id], "B's list holds only its own report");

    // ---- costs OFF: the hours stay visible (they are not money); amounts, rates and the basis are hidden; the REVIEW flag (codes only) stays visible ----
    const adminList = await call(admin.id, "/api/drilling-reports", reports.GET as never);
    const hide = await call(admin.id, "/api/admin/cost-visibility", costRoute.PUT as never, {}, "PUT", { role: "MANAGER", value: false, expectedValue: true, reason: "Setup/standby billing redaction check" });
    assert.equal(hide.status, 200, JSON.stringify(hide.body));
    const mgrList = await call(manager.id, "/api/drilling-reports", reports.GET as never);
    assert.equal(mgrList.status, 200);
    const mgrRows = mgrList.body!.data as Json[];
    assert.ok(mgrRows.every((x) => x.billableAmount === "hidden"), "every amount hidden");
    const mA1 = mgrRows.find((x) => x.id === a1)!;
    assert.deepEqual([mA1.setupHours, mA1.standbyHours], [2, 3], "hours are operational data and stay visible");
    assert.deepEqual(mgrRows.find((x) => x.id === m1)!.unpriced, { noRate: ["SETUP_HOURS"], unitMismatch: [], held: [] }, "the REVIEW flag stays visible with costs OFF");
    assert.deepEqual({ data: mgrList.body!.data, stats: mgrList.body!.stats }, JSON.parse(JSON.stringify((await import("../src/lib/cost-visibility")).redactCostFields({ data: adminList.body!.data, stats: adminList.body!.stats }, false))), "list: exactly the redacted shape");
    const money = /190\.75|200\.75|228|1100|177\.7|1776|"billableAmount":\d|"unitRate"|\b999\b|\b777\b|30\.25/;
    assert.doesNotMatch(JSON.stringify(mgrList.body), money, "no amount or rate reaches a role with costs OFF");
    const mPost = await call(manager.id, "/api/drilling-reports", reports.POST as never, {}, "POST", body({ date: "2026-03-20", setupHours: 2, standbyHours: 3 }));
    assert.equal(mPost.status, 201, JSON.stringify(mPost.body).slice(0, 300));
    assert.deepEqual([mPost.body!.calculatedBillableAmount, mPost.body!.data.billableAmount, mPost.body!.stats.billableActivity], ["hidden", "hidden", "hidden"], "POST echo");
    assert.doesNotMatch(JSON.stringify(mPost.body), money);
    assert.equal((await row(mPost.body!.data.id)).billableAmount, 200.75, "priced the same whoever saves it (2 h x 55 edited old rate + 3 h x 30.25)");
    const mPatch = await patch(mPost.body!.data.id, body({ holeNumber: mPost.body!.data.holeNumber, date: "2026-03-20", setupHours: 1, standbyHours: 3 }), manager.id);
    assert.equal(mPatch.status, 200, JSON.stringify(mPatch.body).slice(0, 300));
    assert.equal(mPatch.body!.data.billableAmount, "hidden", "PATCH echo");
    assert.doesNotMatch(JSON.stringify(mPatch.body), money);
    const auditRes = await call(manager.id, `/api/audit-logs?entityType=drilling_report`, auditLogs.GET as never);
    assert.equal(auditRes.status, 200);
    assert.doesNotMatch(JSON.stringify(auditRes.body), /"billableAmount":\d|"unitRate"/, "audit hides amounts");
    const afters = (auditRes.body!.data as Json[]).map((x) => x.afterValue).filter(Boolean);
    assert.ok(afters.length > 0 && afters.every((v: Json) => v.billableAmount === "hidden" && v.billableBasis === "hidden"), "audit: amount and basis hidden with costs OFF");

    // ---- costs OFF, the project side (the cost toggle is in the stack): the new rate lines show their code, unit and dates, never the rate; the spending breakdown hides the money too ----
    const adminProj = await call(admin.id, `/api/projects?projectId=${project.id}`, projectsApi.GET as never);
    const adminLines = (adminProj.body!.data as Json[])[0].billingRateItems as Json[];
    assert.ok(adminLines.some((l) => l.itemCode === "SETUP_HOURS" && l.unitRate === 60) && adminLines.some((l) => l.itemCode === "STANDBY_HOURS" && l.unitRate === 36), "costs ON: the Admin sees the hour rates");
    const mgrProj = await call(manager.id, `/api/projects?projectId=${project.id}`, projectsApi.GET as never);
    assert.equal(mgrProj.status, 200);
    const mgrLines = (mgrProj.body!.data as Json[])[0].billingRateItems as Json[];
    assert.ok(mgrLines.length >= 3 && mgrLines.every((l) => l.unitRate === "hidden"), "costs OFF: every rate line's unitRate is hidden");
    assert.ok(mgrLines.some((l) => l.itemCode === "SETUP_HOURS" && l.unit === "hour"), "code and unit stay visible");
    assert.doesNotMatch(JSON.stringify(mgrProj.body), /"unitRate":\d|"contractRatePerM":\d/, "no rate or contract rate reaches the Manager");
    const mgrSummary = await call(manager.id, `/api/spending/summary?projectId=${project.id}`, spendingSummary.GET as never);
    assert.doesNotMatch(JSON.stringify(mgrSummary.body), /"unitRate":\d|"revenue":\d/, "the spending breakdown hides rates and revenue with costs OFF");
    // a Manager with costs OFF cannot send a hidden money value into a report line either (the cost-input check of the toggle still applies on the stack)
    const badMoney = await call(manager.id, "/api/drilling-reports", reports.POST as never, {}, "POST", body({ setupHours: 1, billableAmount: "hidden" }));
    assert.ok([201, 400].includes(badMoney.status), `a client-sent amount is ignored or refused (${badMoney.status})`);
    if (badMoney.status === 201) assert.equal((await row(badMoney.body!.data.id)).billableAmount, 55, "the amount is always computed by the server (2026-03-15: 1 h x 55)");

    // ---- F-SS1 (Scout): rig moves AND set-up hours on one report bill twice. With a SETUP_HOURS rate in force the per-move line is not billed ----
    await card(COMPANY_A, project.id, { itemCode: "RIG_MOVE", unit: "move", unitRate: 500, sortOrder: 40 });
    const dbl = await create({ totalMetersDrilled: 10, fromMeter: 0, toMeter: 10, rigMoves: 1, setupHours: 2, billableLines: [M(10), { itemCode: "RIG_MOVE", unit: "move", quantity: 1 }] });
    const dblRow = await row(dbl);
    assert.equal(dblRow.billableAmount, 1110, "10 m x 100 + 2 h x 55 in force on 2026-03-15; the per-move line is not billed (was 1610)");
    assert.deepEqual(linesOf(dblRow), [["METER_DRILLED", "meter", 10], ["SETUP_HOURS", "hour", 2]], "the stored lines have no RIG_MOVE");
    assert.equal(dblRow.rigMoves, 1, "the move itself is still recorded on the report");
    const dblPatch = await patch(dbl, body({ holeNumber: dblRow.holeNumber, totalMetersDrilled: 10, fromMeter: 0, toMeter: 10, rigMoves: 1, setupHours: 1 }));
    assert.equal(dblPatch.status, 200, JSON.stringify(dblPatch.body).slice(0, 300));
    assert.equal((await row(dbl)).billableAmount, 1055, "PATCH without lines keeps the rule: 10 m + 1 h x 55");
    const projectMv = await mkProject(COMPANY_A, client.id, rig.id, "SB Pit MV (per-move rate only)");
    await card(COMPANY_A, projectMv.id, { itemCode: "METER_DRILLED", unit: "meter", unitRate: 100, sortOrder: 10 });
    await card(COMPANY_A, projectMv.id, { itemCode: "RIG_MOVE", unit: "move", unitRate: 500, sortOrder: 40 });
    const onlyMove = await create({ projectId: projectMv.id, totalMetersDrilled: 10, fromMeter: 0, toMeter: 10, rigMoves: 1, billableLines: [M(10), { itemCode: "RIG_MOVE", unit: "move", quantity: 1 }] });
    assert.equal((await row(onlyMove)).billableAmount, 1500, "a project with a per-move rate and no SETUP_HOURS rate keeps billing moves: 10 m + 1 move");

    // ---- F-SS7: a rig move with NO set-up hours while a SETUP_HOURS rate is in force bills nothing: it goes to REVIEW (billingReview.moveUnbilled), never a silent 0 ----
    const mv0Lines = { totalMetersDrilled: 10, fromMeter: 0, toMeter: 10, rigMoves: 1, billableLines: [M(10), { itemCode: "RIG_MOVE", unit: "move", quantity: 1 }] };
    const mvOpen = [] as string[];
    for (const [label, hrs] of [["0", { setupHours: 0 }], ["omitted", {}]] as const) {
      const id = await create({ ...mv0Lines, ...hrs });
      const rr = await row(id);
      assert.equal(rr.billableAmount, 1000, `setup hours ${label}: the move is not billed (10 m x 100)`);
      assert.deepEqual((rr.billingReview as { moveUnbilled?: string[] } | null)?.moveUnbilled, ["RIG_MOVE"], `setup hours ${label}: the move is stored as REVIEW`);
      mvOpen.push(id);
    }
    const mvNoLine = await create({ totalMetersDrilled: 10, fromMeter: 0, toMeter: 10, rigMoves: 2, billableLines: [M(10)] });
    assert.deepEqual(((await row(mvNoLine)).billingReview as { moveUnbilled?: string[] } | null)?.moveUnbilled, ["RIG_MOVE"], "a recorded move count with no per-move line is REVIEW too");
    const mvList = await call(admin.id, "/api/drilling-reports", reports.GET as never);
    const mvRows = (mvList.body!.data as Json[]).filter((x) => mvOpen.includes(x.id));
    assert.equal(mvRows.length, 2);
    assert.ok(mvRows.every((x) => (x.unpriced?.moveUnbilled ?? [])[0] === "RIG_MOVE"), "the list carries the flag as `unpriced`");
    const mvPost = await call(admin.id, "/api/drilling-reports", reports.POST as never, {}, "POST", body({ ...mv0Lines, setupHours: 0 }));
    assert.deepEqual(mvPost.body!.data.unpriced.moveUnbilled, ["RIG_MOVE"], "and so does the save echo");
    const mvAudit = JSON.parse((await base.auditLog.findFirstOrThrow({ where: { entityType: "drilling_report", entityId: mvPost.body!.data.id, action: "create" } })).afterValueJson!);
    assert.deepEqual(mvAudit.unpriced.moveUnbilled, ["RIG_MOVE"], "and the audit row");
    const mvFix = await patch(mvOpen[0], body({ ...mv0Lines, holeNumber: (await row(mvOpen[0])).holeNumber, setupHours: 1.5 }));
    assert.equal(mvFix.status, 200, JSON.stringify(mvFix.body).slice(0, 200));
    assert.equal((await row(mvOpen[0])).billingReview, null, "entering the set-up hours clears the review");
    assert.equal((await row(dbl)).billingReview, null, "a move WITH set-up hours has nothing to review (hours billed, F-SS1)");
    assert.equal((await row(onlyMove)).billingReview, null, "a project with only a per-move rate: the move bills, nothing to review");
    const noMove = await create({ totalMetersDrilled: 10, fromMeter: 0, toMeter: 10, billableLines: [M(10)] });
    assert.equal((await row(noMove)).billingReview, null, "no move recorded and no set-up hours: no review");

    // ---- F-SS4 / F-SS6: blank set-up and standby hours both mean 0; a negative is refused for both (POST and PATCH) ----
    for (const blank of ["", null]) {
      const bl = await create({ setupHours: blank, standbyHours: blank, billableLines: [] });
      const blRow = await row(bl);
      assert.deepEqual([blRow.setupHours, blRow.standbyHours, blRow.billingReview, linesOf(blRow)], [0, 0, null, []], `blank (${JSON.stringify(blank)}) = 0 for both: no line, no review`);
    }
    for (const field of ["setupHours", "standbyHours"]) {
      for (const bad of [-2, "-2", "abc"]) {
        const res = await call(admin.id, "/api/drilling-reports", reports.POST as never, {}, "POST", body({ [field]: bad }));
        assert.equal(res.status, 400, `POST ${field}=${JSON.stringify(bad)} is refused`);
        assert.match(String(res.body!.message), field === "setupHours" ? /^Set-up hours must be/ : /^Standby hours must be/);
      }
    }
    const hrsId = await create({ setupHours: 1, standbyHours: 1 });
    const hrsRow = await row(hrsId);
    const negPatch = await patch(hrsId, body({ holeNumber: hrsRow.holeNumber, standbyHours: -2 }));
    assert.equal(negPatch.status, 400, "PATCH standbyHours -2 is refused");
    assert.deepEqual([(await row(hrsId)).standbyHours, (await row(hrsId)).setupHours], [1, 1], "and nothing is stored");
    const blankPatch = await patch(hrsId, body({ holeNumber: hrsRow.holeNumber, setupHours: "", standbyHours: "" }));
    assert.equal(blankPatch.status, 200, JSON.stringify(blankPatch.body).slice(0, 200));
    assert.deepEqual([(await row(hrsId)).setupHours, (await row(hrsId)).standbyHours], [0, 0], "PATCH with blank hours sets 0");

    // ---- F-SS3: the approved-report detail on the spending page, and the Approvals queue, carry set-up hours and the Needs-review flags ----
    const projectNoHours = await mkProject(COMPANY_A, client.id, rig.id, "SB Pit NH (no hour rates)");
    await card(COMPANY_A, projectNoHours.id, { itemCode: "METER_DRILLED", unit: "meter", unitRate: 100, sortOrder: 10 });
    const nh = await create({ projectId: projectNoHours.id, totalMetersDrilled: 10, fromMeter: 0, toMeter: 10, setupHours: 2.5, billableLines: [M(10)] });
    await base.drillReport.update({ where: { id: nh }, data: { approvalStatus: "APPROVED" } });
    for (const who of [admin.id, manager.id]) {
      const det = await call(who, `/api/spending/drilling-reports/${nh}`, spendingDetail.GET as never, fx.params({ reportId: nh }));
      assert.equal(det.status, 200, JSON.stringify(det.body).slice(0, 300));
      assert.equal(det.body!.data.setupHours, 2.5, "the detail carries the set-up hours");
      assert.deepEqual(det.body!.data.billingReview?.noRate, ["SETUP_HOURS"], "and the stored review flag (item codes only)");
    }
    const detOff = await call(manager.id, `/api/spending/drilling-reports/${nh}`, spendingDetail.GET as never, fx.params({ reportId: nh }));
    assert.ok(
      !("billableAmount" in (detOff.body!.data as object)) || detOff.body!.data.billableAmount === "hidden" || detOff.body!.data.billableAmount === 0,
      "costs OFF (Manager): the amount is still not shown"
    );
    const pageSrc = fs.readFileSync("src/app/spending/drilling-reports/page.tsx", "utf8");
    assert.match(pageSrc, /label="Pack \/ move \/ set-up hours"/, "the spending page detail shows the set-up hours row");
    assert.match(pageSrc, /formatBillingReview\(selectedReport\)/, "and the Needs review line");
    const inboxSrc = fs.readFileSync("src/app/approvals/approvals-inbox-items.ts", "utf8");
    assert.match(inboxSrc, /label: "Setup hours"/, "the Approvals queue shows Setup hours");
    assert.match(inboxSrc, /formatBillingReview\(row\)/, "and the Needs review flag");

    // ---- F-SS8: a PATCH that omits setupHours and/or standbyHours keeps the stored value for BOTH fields (omitted = unchanged; explicit null/blank = 0) ----
    const keepId = await create({ setupHours: 2, standbyHours: 3 });
    const keepRow = await row(keepId);
    assert.deepEqual([keepRow.setupHours, keepRow.standbyHours, keepRow.billableAmount], [2, 3, 200.75], "2 h x 55 + 3 h x 30.25");
    const stateOf = async () => { const x = await row(keepId); return [x.setupHours, x.standbyHours, x.billableAmount, linesOf(x)]; };
    const keepLines = [["SETUP_HOURS", "hour", 2], ["STANDBY_HOURS", "hour", 3]];
    const pBoth = await patch(keepId, body({ holeNumber: keepRow.holeNumber, comments: "omits both hour fields" }));
    assert.equal(pBoth.status, 200, JSON.stringify(pBoth.body).slice(0, 200));
    assert.deepEqual(await stateOf(), [2, 3, 200.75, keepLines], "omitting BOTH keeps both hours, the lines and the amount (standby was reset to 0 before)");
    const pNoStandby = await patch(keepId, body({ holeNumber: keepRow.holeNumber, setupHours: 4 }));
    assert.equal(pNoStandby.status, 200);
    assert.deepEqual(await stateOf(), [4, 3, 310.75, [["SETUP_HOURS", "hour", 4], ["STANDBY_HOURS", "hour", 3]]], "omitting standbyHours keeps standby; setup 4 h x 55 + 3 h x 30.25");
    const pNoSetup = await patch(keepId, body({ holeNumber: keepRow.holeNumber, standbyHours: 1 }));
    assert.equal(pNoSetup.status, 200);
    assert.deepEqual(await stateOf(), [4, 1, 250.25, [["SETUP_HOURS", "hour", 4], ["STANDBY_HOURS", "hour", 1]]], "omitting setupHours keeps set-up; standby 1 h x 30.25");
    const pNull = await patch(keepId, body({ holeNumber: keepRow.holeNumber, standbyHours: null }));
    assert.equal(pNull.status, 200);
    assert.deepEqual(await stateOf(), [4, 0, 220, [["SETUP_HOURS", "hour", 4]]], "an explicit null is 0 (the hours-input rule), the line goes away");
    const pBlank = await patch(keepId, body({ holeNumber: keepRow.holeNumber, setupHours: "" }));
    assert.equal(pBlank.status, 200);
    assert.deepEqual(await stateOf(), [0, 0, 0, []], "a blank set-up hours is 0; standby (omitted) stays at its stored 0");
    const pBad = await patch(keepId, body({ holeNumber: keepRow.holeNumber, standbyHours: -1 }));
    assert.equal(pBad.status, 400, "a negative is still refused");

    // ---- F-SS2, in the app: a report line with a retired hour name is refused with a message that points at the new items ----
    const oldName = await call(admin.id, "/api/drilling-reports", reports.POST as never, {}, "POST", body({ billableLines: [{ itemCode: "PACK_MOVE_SET", unit: "hour", quantity: 2 }] }));
    assert.equal(oldName.status, 400);
    assert.match(String(oldName.body!.message), /Use SETUP_HOURS .* or STANDBY_HOURS/, "the rejection names SETUP_HOURS / STANDBY_HOURS");
    const unknown = await call(admin.id, "/api/drilling-reports", reports.POST as never, {}, "POST", body({ billableLines: [{ itemCode: "SOMETHING_ELSE", unit: "hour", quantity: 2 }] }));
    assert.equal(unknown.status, 400);
    assert.doesNotMatch(String(unknown.body!.message), /SETUP_HOURS/, "an unrelated unknown code gets no hint");

    // ---- composite FK / tenant gates unchanged (no table, no tenant column, no FK was added) ----
    const gates = (await evaluateGates(base)).gates;
    const g1 = gates.find((g) => g.gate.startsWith("G1"))!;
    assert.ok(g1.ok && /^106 /.test(g1.detail), `G1: ${g1.detail}`);
    const tenant = contractTenantTables();
    const notNull = await base.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = current_schema() AND column_name = 'companyId' AND is_nullable = 'NO' AND table_name = ANY($1::text[])`, tenant);
    assert.deepEqual([tenant.length, Number(notNull[0].n)], [42, 42], "G2: 42 tenant tables, each companyId NOT NULL");

    // ---- the migration is safe to re-run; the rollback is re-runnable (it drops the two columns and keeps every stored amount and line); re-applying restores them ----
    const amountsBefore = await base.drillReport.findMany({ select: { id: true, billableAmount: true }, orderBy: { id: "asc" } });
    executeSqlFile(url, `prisma/migrations/${MIG}/migration.sql`);
    executeSqlFile(url, `prisma/migrations/${MIG}/migration.sql`);
    assert.equal((await row(a1)).setupHours, 2, "re-running the migration keeps the data");
    const linesBefore = await base.drillReportBillableLine.count();
    executeSqlFile(url, `prisma/rollback/${MIG}.down.sql`);
    executeSqlFile(url, `prisma/rollback/${MIG}.down.sql`);
    const gone = await base.$queryRawUnsafe<Array<{ column_name: string }>>(`SELECT column_name FROM information_schema.columns WHERE table_name = 'DrillReport' AND table_schema = current_schema() AND column_name IN ('setupHours', 'billingReview')`);
    assert.deepEqual(gone, [], "rollback dropped both columns");
    assert.equal((await base.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM pg_constraint WHERE conname = 'DrillReport_setupHours_check'`))[0].n, 0n);
    const amountsAfter = await base.$queryRawUnsafe<Array<{ id: string; billableAmount: number }>>(`SELECT id, "billableAmount" FROM "DrillReport" ORDER BY id`);
    assert.deepEqual(amountsAfter, amountsBefore, "rollback keeps every stored amount");
    assert.equal(await base.drillReportBillableLine.count(), linesBefore, "rollback keeps every stored line");
    executeSqlFile(url, `prisma/migrations/${MIG}/migration.sql`);
    assert.equal(Number((await base.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM information_schema.columns WHERE table_name = 'DrillReport' AND table_schema = current_schema() AND column_name IN ('setupHours', 'billingReview')`))[0].n), 2, "re-applied after the rollback");

    console.log("setup/standby billing db passed: priced on the report date, missing rate = REVIEW (stored, audited, listed), rate change mid-project, PATCH rules, invalid input, tenant isolation, costs OFF, migration + rollback re-runnable, gates unchanged");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
