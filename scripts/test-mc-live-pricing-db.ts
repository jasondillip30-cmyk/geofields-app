// Wave 2 live pricing (dec4 §2) on a real Postgres, SYNTHETIC data only: the live drill-report routes (POST create, PATCH edit, GET list) price with the
// rate line in force on the REPORT DATE (effectiveFrom/To, NULL from = project start). Covers: rate on the date, boundary dates, no rate (unpriced, never a
// guess), the legacy contract fallback only without lines, unit mismatch, an edit re-prices while a rate edit does not touch the stored price, tenant
// isolation, and that with costs OFF every response redacts exactly as before.
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";

import * as costRoute from "../src/app/api/admin/cost-visibility/route";
import * as auditLogs from "../src/app/api/audit-logs/route";
import * as reports from "../src/app/api/drilling-reports/route";
import * as reportById from "../src/app/api/drilling-reports/[reportId]/route";
import { redactCostFields } from "../src/lib/cost-visibility";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const B = "cmp_livep_b";
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const M = (n: number): { itemCode: string; unit: string; quantity: number } => ({ itemCode: "METER_DRILLED", unit: "meter", quantity: n });
const SB = (n: number) => ({ itemCode: "STANDBY", unit: "hour", quantity: n });
const WT = (n: number) => ({ itemCode: "WORK_TIME", unit: "hour", quantity: n });

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    const fx = memberFixtures(base);
    await fx.company(B, "Live B");
    const admin = await fx.member(COMPANY_A, "lp-admin", "ADMIN");
    const manager = await fx.member(COMPANY_A, "lp-manager", "MANAGER");
    const adminB = await fx.member(B, "lp-admin-b", "ADMIN");
    const call = async (who: string, path: string, h: (r: never, c: never) => Promise<Response>, ctx: unknown = {}, method = "GET", body?: unknown) =>
      fx.json(h(fx.req(path, await fx.token(who), method, body) as never, ctx as never));

    const client = await base.client.create({ data: { companyId: COMPANY_A, name: "Live Co" } });
    const rig = await base.rig.create({ data: { companyId: COMPANY_A, rigCode: "LIVE-RIG", model: "m", serialNumber: "lp-1", status: "ACTIVE" } as never });
    const project = await base.project.create({ data: { companyId: COMPANY_A, clientId: client.id, name: "Live Pit", location: "L", startDate: new Date("2020-01-01"), status: "ACTIVE", assignedRigId: rig.id, contractRatePerM: 7.77 } as never });
    const card = (companyId: string, projectId: string, o: Record<string, unknown>) => base.projectBillingRateItem.create({ data: { companyId, projectId, label: String(o.itemCode), ...o } as never });
    const meterLine = await card(COMPANY_A, project.id, { itemCode: "METER_DRILLED", unit: "meter", unitRate: 123.45, effectiveFrom: new Date("2026-03-01"), effectiveTo: new Date("2026-03-31"), sortOrder: 10 });
    await card(COMPANY_A, project.id, { itemCode: "WORK_TIME", unit: "hour", unitRate: 40.75, sortOrder: 20 }); // NULL from = project start
    await card(COMPANY_A, project.id, { itemCode: "STANDBY", unit: "hour", unitRate: 30.25, effectiveFrom: new Date("2026-04-01"), sortOrder: 50 });
    // company B: same project name and codes, very different rates
    const clientB = await base.client.create({ data: { companyId: B, name: "Live Co B" } });
    const rigB = await base.rig.create({ data: { companyId: B, rigCode: "LIVE-RIG-B", model: "m", serialNumber: "lp-b", status: "ACTIVE" } as never });
    const projectB = await base.project.create({ data: { companyId: B, clientId: clientB.id, name: "Live Pit", location: "L", startDate: new Date("2020-01-01"), status: "ACTIVE", assignedRigId: rigB.id, contractRatePerM: 55.55 } as never });
    await card(B, projectB.id, { itemCode: "METER_DRILLED", unit: "meter", unitRate: 999.99, sortOrder: 10 });

    let hole = 0;
    const body = (o: Record<string, unknown>) => ({ date: "2026-03-15", projectId: project.id, rigId: rig.id, holeNumber: `LP-H${++hole}`, areaLocation: "North", fromMeter: 0, toMeter: 10, totalMetersDrilled: 10, workHours: 5, shift: "DAY", ...o });
    const stored = async (id: string) => (await base.drillReport.findUniqueOrThrow({ where: { id } })).billableAmount;
    const create = async (o: Record<string, unknown>, who = admin.id) => {
      const res = await call(who, "/api/drilling-reports", reports.POST as never, {}, "POST", body(o));
      assert.equal(res.status, 201, JSON.stringify(res.body).slice(0, 300));
      return res.body!.data.id as string;
    };

    // ---- the rate in force on the report date ----
    const r1 = await create({ billableLines: [M(10)] });
    assert.equal(await stored(r1), 1234.5, "10 m x 123.45 on 2026-03-15");
    const w1 = await create({ billableLines: [WT(5)] });
    assert.equal(await stored(w1), 203.75, "WORK_TIME has a NULL from: in force from the project start");
    // ---- boundary dates: from and to are inclusive; outside them there is NO rate, so the report is unpriced (not the contract rate, not today's rate) ----
    for (const [date, want] of [["2026-03-01", 1234.5], ["2026-03-31", 1234.5], ["2026-04-01", 0], ["2026-02-28", 0], ["2026-12-31", 0]] as const) {
      const id = await create({ date, billableLines: [M(10)] });
      assert.equal(await stored(id), want, `METER_DRILLED rate on ${date}`);
    }
    // ---- no rate in force for a line: unpriced and listed in the audit entry; the other lines still price ----
    const sb = await create({ billableLines: [SB(2)] });
    assert.equal(await stored(sb), 0, "STANDBY starts 2026-04-01: nothing in force on 2026-03-15");
    const sbAudit = await base.auditLog.findFirstOrThrow({ where: { entityType: "drilling_report", entityId: sb, action: "create" } });
    assert.deepEqual([JSON.parse(sbAudit.afterValueJson!).billableBasis, JSON.parse(sbAudit.afterValueJson!).unpriced], ["LINES", { noRate: ["STANDBY"], unitMismatch: [], held: [] }]);
    const mixed = await create({ billableLines: [M(10), SB(2)] });
    assert.equal(await stored(mixed), 1234.5, "priced lines add; the line with no rate adds 0");
    const lateStandby = await create({ date: "2026-04-01", billableLines: [SB(2)] });
    assert.equal(await stored(lateStandby), 60.5, "STANDBY in force from its start day: 2 h x 30.25");
    // ---- legacy contract fallback: only a report WITHOUT billable lines (the old behaviour) ----
    const legacy = await create({});
    assert.equal(await stored(legacy), 77.7, "no billable lines: metres x Project.contractRatePerM, as before");
    assert.equal(JSON.parse((await base.auditLog.findFirstOrThrow({ where: { entityId: legacy, action: "create" } })).afterValueJson!).billableBasis, "CONTRACT");
    // ---- unit mismatch: the live validation still refuses it (400); the pricer never guesses ----
    const before = await base.drillReport.count();
    const mismatch = await call(admin.id, "/api/drilling-reports", reports.POST as never, {}, "POST", body({ billableLines: [{ itemCode: "METER_DRILLED", unit: "hour", quantity: 10 }] }));
    assert.deepEqual([mismatch.status, /Unit mismatch/.test(JSON.stringify(mismatch.body))], [400, true]);
    assert.equal(await base.drillReport.count(), before, "refused: nothing stored");

    // ---- an EDIT of the report re-prices (new date, new lines); the rate in force on the new date decides ----
    const patch = (id: string, o: Record<string, unknown>, who = admin.id) => call(who, `/api/drilling-reports/${id}`, reportById.PATCH as never, fx.params({ reportId: id }), "PATCH", o);
    const p1 = await patch(r1, body({ date: "2026-04-01", holeNumber: "LP-H1", billableLines: [M(10)] }));
    assert.equal(p1.status, 200, JSON.stringify(p1.body).slice(0, 300));
    assert.equal(await stored(r1), 0, "edited to a date with no METER_DRILLED rate in force: unpriced (the old code kept 1234.50)");
    const p2 = await patch(r1, body({ date: "2026-03-20", holeNumber: "LP-H1", billableLines: [M(4)] }));
    assert.equal(p2.status, 200);
    assert.equal(await stored(r1), 493.8, "edited back into the window: 4 m x 123.45");
    const editAudit = await base.auditLog.findFirstOrThrow({ where: { entityId: r1, action: "edit" }, orderBy: { createdAt: "desc" } });
    assert.equal(JSON.parse(editAudit.afterValueJson!).billableBasis, "LINES");

    // ---- a rate-card edit does NOT touch a stored price; the list recomputes from the rate in force on each report's date ----
    await base.projectBillingRateItem.update({ where: { id: meterLine.id }, data: { unitRate: 150 } });
    assert.equal(await stored(r1), 493.8, "stored price unchanged by the rate edit");
    assert.equal(await stored(mixed), 1234.5);
    const listed = await call(admin.id, "/api/drilling-reports", reports.GET as never);
    const amountOf = (id: string) => (listed.body!.data as Json[]).find((r) => r.id === id)!.billableAmount;
    assert.equal(amountOf(r1), 600, "list (read-time, as before): the current rate line value on the report date, 4 m x 150");
    await base.projectBillingRateItem.update({ where: { id: meterLine.id }, data: { unitRate: 123.45 } });
    const listed2 = await call(admin.id, "/api/drilling-reports", reports.GET as never);
    const dated = (id: string) => (listed2.body!.data as Json[]).find((r) => r.id === id)!.billableAmount;
    assert.deepEqual([dated(r1), dated(w1), dated(legacy), dated(lateStandby)], [493.8, 203.75, 77.7, 60.5], "list prices each report with the rate in force on its own date");
    const outOfWindow = await create({ date: "2026-06-01", billableLines: [M(10)] });
    assert.equal(await stored(outOfWindow), 0);
    const listed3 = await call(admin.id, "/api/drilling-reports", reports.GET as never);
    assert.equal((listed3.body!.data as Json[]).find((r) => r.id === outOfWindow)!.billableAmount, 0, "list: a report outside every rate window is unpriced, not priced at today's rate (the old list repriced it at 123.45 x 10)");
    const sbListed = (listed3.body!.data as Json[]).find((r) => r.id === sb)!.billableAmount;
    assert.equal(sbListed, 0, "list: STANDBY (starts April) does not price a March report");

    // ---- tenant isolation ----
    const rB = await create({ projectId: projectB.id, rigId: rigB.id, billableLines: [M(10)] }, adminB.id);
    assert.equal(await stored(rB), 9999.9, "company B prices with its own rate line");
    assert.equal(await stored(r1), 493.8, "company A untouched by company B's 999.99 line");
    assert.equal((await patch(r1, body({ billableLines: [M(1)] }), adminB.id)).status, 404, "company B cannot edit company A's report");
    assert.equal(await stored(r1), 493.8);
    const listB = await call(adminB.id, "/api/drilling-reports", reports.GET as never);
    assert.deepEqual((listB.body!.data as Json[]).map((r) => r.id), [rB], "company B's list holds only its own report");
    assert.equal((listB.body!.data as Json[])[0].billableAmount, 9999.9);
    assert.equal(await base.drillReport.count({ where: { companyId: B } }), 1);

    // ---- costs OFF: responses redact exactly as before (the Manager's money comes back as the Admin's response run through redactCostFields) ----
    const adminList = await call(admin.id, "/api/drilling-reports", reports.GET as never);
    assert.ok(typeof (adminList.body!.data as Json[])[0].billableAmount === "number" && adminList.body!.stats.billableActivity !== "hidden", "costs ON: numbers");
    const hide = await call(admin.id, "/api/admin/cost-visibility", costRoute.PUT as never, {}, "PUT", { role: "MANAGER", value: false, expectedValue: true, reason: "Live pricing redaction check" });
    assert.equal(hide.status, 200, JSON.stringify(hide.body));
    const mgrList = await call(manager.id, "/api/drilling-reports", reports.GET as never);
    assert.equal(mgrList.status, 200);
    // (the route redacts data and stats; counts are operational and stay as they are)
    assert.deepEqual({ data: mgrList.body!.data, stats: mgrList.body!.stats }, redactCostFields({ data: adminList.body!.data, stats: adminList.body!.stats }, false), "list: exactly the redacted shape, nothing extra and nothing left in");
    assert.deepEqual(mgrList.body!.counts, adminList.body!.counts, "counts untouched");
    assert.ok((mgrList.body!.data as Json[]).every((r) => r.billableAmount === "hidden" && r.project.contractRatePerM === "hidden"), "every row hidden");
    assert.equal(mgrList.body!.stats.billableActivity, "hidden");
    const money = /1234\.5|493\.8|203\.75|77\.7|60\.5|123\.45|40\.75|30\.25|7\.77|9999|999\.99|"billableAmount":\d/;
    assert.doesNotMatch(JSON.stringify(mgrList.body), money, "no amount or rate reaches a role with costs OFF");
    const mPost = await call(manager.id, "/api/drilling-reports", reports.POST as never, {}, "POST", body({ billableLines: [M(10)] }));
    assert.equal(mPost.status, 201, JSON.stringify(mPost.body).slice(0, 300));
    assert.deepEqual([mPost.body!.calculatedBillableAmount, mPost.body!.data.billableAmount, mPost.body!.stats.billableActivity], ["hidden", "hidden", "hidden"], "POST echo");
    assert.doesNotMatch(JSON.stringify(mPost.body), money);
    assert.equal(await stored(mPost.body!.data.id), 1234.5, "priced the same whoever saves it");
    const mPatch = await patch(mPost.body!.data.id, body({ holeNumber: mPost.body!.data.holeNumber, billableLines: [M(2)] }), manager.id);
    assert.equal(mPatch.status, 200, JSON.stringify(mPatch.body).slice(0, 300));
    assert.equal(mPatch.body!.data.billableAmount, "hidden", "PATCH echo");
    assert.doesNotMatch(JSON.stringify(mPatch.body), money);
    assert.equal(await stored(mPost.body!.data.id), 246.9);
    const audit = await call(manager.id, `/api/audit-logs?entityType=drilling_report`, auditLogs.GET as never);
    assert.equal(audit.status, 200);
    const afters = (audit.body!.data as Json[]).map((a) => a.afterValue).filter(Boolean);
    assert.ok(afters.length > 0 && afters.every((v: Json) => v.billableAmount === "hidden" && v.billableBasis === "hidden"), "audit: amount and basis hidden with costs OFF");
    assert.doesNotMatch(JSON.stringify(audit.body), /"billableAmount":\d/);
    const adminAudit = await call(admin.id, `/api/audit-logs?entityType=drilling_report`, auditLogs.GET as never);
    assert.ok((adminAudit.body!.data as Json[]).some((a) => a.afterValue?.billableBasis === "LINES"), "costs ON: the Admin sees the basis");

    console.log("live pricing db passed: priced on the report date (boundaries inclusive, NULL from = project start); no rate = unpriced and audited (never a guess); legacy fallback only without lines; unit mismatch refused; an edit re-prices, a rate edit never changes the stored price; list prices per report date; tenant isolation; costs OFF redacts exactly as before (list, POST, PATCH, audit)");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
