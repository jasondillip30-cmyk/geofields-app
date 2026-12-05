// Wave 2, dec4 spec §4: LTIFR / TRIFR hours worked, SYNTHETIC data only, real Postgres. Proves: the formula (exact decimals, half-up), zero or
// missing hours = "n/a", manual hours that are tenant-scoped, audited and Admin / safety-reviewer only, counts that follow the spec (reviewed
// LOST_TIME / FATALITY, INJURY; each incident once), manual wins, and the automatic sources are hooks only.
import assert from "node:assert/strict";
import { Prisma, PrismaClient } from "@prisma/client";

import * as hoursRoute from "../src/app/api/safety-incidents/hours/route";
import * as ratesRoute from "../src/app/api/safety-incidents/rates/route";
import { HOURS_SOURCES, AUTO_HOURS_PROVIDERS, resolveHours } from "../src/lib/safety/hours-sources";
import { injuryCounts, injuryRate, injuryRates, NOT_AVAILABLE } from "../src/lib/safety/injury-rates";
import { parseScope } from "../src/lib/safety/hours-server";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const B = "cmp_safety_b";

async function main() {
  // ---- pure: the formula ----
  assert.equal(injuryRate(2, "1000000"), "2.00", "2 injuries in 1,000,000 hours");
  assert.equal(injuryRate(1, "500000.00"), "2.00");
  assert.equal(injuryRate(3, "123456.78"), "24.30".replace("24.30", String(new Prisma.Decimal(3_000_000).div("123456.78").toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toFixed(2))));
  assert.equal(injuryRate(1, "200000000.00"), "0.01", "0.005 rounds half-up");
  assert.equal(injuryRate(1, "400000000"), "0.00", "0.0025 rounds down, but is a real zero rate, not n/a");
  assert.equal(injuryRate(0, "1000"), "0.00", "no injuries with hours: a real 0.00");
  for (const bad of [0, "0", "0.00", "", "  ", null, undefined, -5, "-1", "abc", "1e3", NaN, Infinity]) assert.equal(injuryRate(5, bad as never), NOT_AVAILABLE, `hours ${String(bad)} -> n/a`);
  assert.equal(injuryRate(-1, "1000"), NOT_AVAILABLE);
  assert.equal(injuryRate(1.5, "1000"), NOT_AVAILABLE);
  assert.deepEqual(injuryCounts(["LOST_TIME", "FATALITY", "INJURY", "FIRST_AID", "NO_INJURY", "UNKNOWN", null, undefined]), { lostTime: 2, recordable: 3 });
  assert.deepEqual(injuryRates(["LOST_TIME"], null), { counts: { lostTime: 1, recordable: 1 }, ltifr: "n/a", trifr: "n/a" });
  let seed = 0x1f2e3d4c;
  const rnd = () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 2 ** 32; };
  for (let i = 0; i < 3000; i += 1) {
    const injuries = Math.floor(rnd() * 40);
    const hours = (Math.floor(rnd() * 5_000_000_00) / 100 + 0.01).toFixed(2);
    const ref = new Prisma.Decimal(injuries).mul(1_000_000).div(hours).toDecimalPlaces(2, Prisma.Decimal.ROUND_HALF_UP).toFixed(2);
    assert.equal(injuryRate(injuries, hours), ref, `fuzz ${i}: ${injuries} / ${hours}`);
  }
  // ---- pure: sources are hooks only ----
  assert.deepEqual([...HOURS_SOURCES], ["MANUAL", "TIMESHEET", "CREW_HOURS"]);
  assert.equal(AUTO_HOURS_PROVIDERS.length, 0, "no automatic provider is registered: nothing is pulled");
  const scope = { periodStart: "2026-01-01", periodEnd: "2026-01-31", projectId: null };
  const none = await resolveHours(scope, null);
  assert.deepEqual([none.used.source, none.used.hours], [null, null]);
  const fake = [{ source: "CREW_HOURS" as const, total: async () => "900.00" }];
  assert.deepEqual((await resolveHours(scope, null, fake)).used, { source: "CREW_HOURS", hours: "900.00" });
  assert.deepEqual((await resolveHours(scope, "1000.00", fake)).used, { source: "MANUAL", hours: "1000.00" }, "manual wins");

  // ---- pure: Scout F-L1 / F-L4 / F-L5 (parseScope is shared by PUT and /rates) ----
  const march = { periodStart: "2026-03-01", periodEnd: "2026-03-31" };
  assert.equal(parseScope(march).projectId, null);
  assert.equal(parseScope({ ...march, projectId: "" }).projectId, null);
  for (const badId of [1, true, { id: "prj" }, ["prj"]]) {
    assert.throws(() => parseScope({ ...march, projectId: badId }), /project reference/, `non-string projectId ${JSON.stringify(badId)} is 400, not company-wide`);
  }
  assert.throws(() => parseScope({ periodStart: "1999-12-01", periodEnd: "2000-01-31" }), /2000 and 2100/);
  assert.throws(() => parseScope({ periodStart: "2100-12-01", periodEnd: "2101-01-01" }), /2000 and 2100/);
  assert.deepEqual(parseScope({ periodStart: "2000-01-01", periodEnd: "2100-12-31" }), { periodStart: "2000-01-01", periodEnd: "2100-12-31", projectId: null });

  // ---- database ----
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    const fx = memberFixtures(base);
    await fx.company(B, "Safety B");
    const admin = await fx.member(COMPANY_A, "sh-admin", "ADMIN");
    const reviewer = await fx.member(COMPANY_A, "sh-reviewer", "MANAGER", {});
    await base.user.update({ where: { id: reviewer.id }, data: { isSafetyReviewer: true } });
    const manager = await fx.member(COMPANY_A, "sh-manager", "MANAGER");
    const office = await fx.member(COMPANY_A, "sh-office", "OFFICE");
    const field = await fx.member(COMPANY_A, "sh-field", "FIELD");
    const adminB = await fx.member(B, "sh-admin-b", "ADMIN");
    const call = async (who: string, path: string, h: (r: never) => Promise<Response>, method = "GET", body?: unknown) => fx.json(h(fx.req(path, await fx.token(who), method, body) as never));
    const put = (who: string, body: unknown) => call(who, "/api/safety-incidents/hours", hoursRoute.PUT as never, "PUT", body);
    const rates = (who: string, q: string) => call(who, `/api/safety-incidents/rates?${q}`, ratesRoute.GET as never);

    const client = await base.client.create({ data: { companyId: COMPANY_A, name: "Safety Test Co" } });
    const projA = await base.project.create({ data: { companyId: COMPANY_A, clientId: client.id, name: "Safety Pit", location: "L", startDate: new Date("2020-01-01") } });
    const projA2 = await base.project.create({ data: { companyId: COMPANY_A, clientId: client.id, name: "Safety Pit 2", location: "L", startDate: new Date("2020-01-01") } });
    const clientB = await base.client.create({ data: { companyId: B, name: "Safety B Co" } });
    const projB = await base.project.create({ data: { companyId: B, clientId: clientB.id, name: "B Pit", location: "L", startDate: new Date("2020-01-01") } });
    let k = 0;
    const incident = (company: string, by: string, occurred: string, impact: string | null, projectId: string | null = null) => base.safetyIncident.create({ data: {
      companyId: company, submissionKey: `sh-${++k}`, reportedById: by, occurredAt: new Date(occurred), kind: "INJURY", location: "Pit", description: "synthetic", confirmedImpact: impact, projectId, state: impact ? "REVIEWING" : "REPORTED" } as never });
    // period 2026-03-01 .. 2026-03-31 (UTC dates, end day included)
    await incident(COMPANY_A, admin.id, "2026-03-05T08:00:00.000Z", "LOST_TIME", projA.id);
    await incident(COMPANY_A, admin.id, "2026-03-31T23:30:00.000Z", "FATALITY");
    await incident(COMPANY_A, admin.id, "2026-03-10T08:00:00.000Z", "INJURY", projA.id);
    await incident(COMPANY_A, admin.id, "2026-03-11T08:00:00.000Z", "FIRST_AID", projA.id);
    await incident(COMPANY_A, admin.id, "2026-03-12T08:00:00.000Z", "NO_INJURY");
    await incident(COMPANY_A, admin.id, "2026-03-13T08:00:00.000Z", "UNKNOWN");
    await incident(COMPANY_A, admin.id, "2026-03-14T08:00:00.000Z", null, projA.id); // unreviewed
    await incident(COMPANY_A, admin.id, "2026-04-01T00:00:00.000Z", "LOST_TIME"); // after the period
    await incident(COMPANY_A, admin.id, "2026-02-28T23:59:59.000Z", "LOST_TIME"); // before the period
    await incident(B, adminB.id, "2026-03-05T08:00:00.000Z", "LOST_TIME", projB.id); // another company
    const P = "from=2026-03-01&to=2026-03-31";

    // ---- permissions: hours writes are Admin or safety reviewer only; anyone with safety view can read rates ----
    for (const [name, who] of [["manager (not a reviewer)", manager.id], ["office", office.id], ["field", field.id]] as const) {
      assert.equal((await put(who, { periodStart: "2026-03-01", periodEnd: "2026-03-31", hours: "1000" })).status, 403, `${name}: cannot enter hours`);
      const viewed = await rates(who, P);
      assert.equal(viewed.status, 200, `${name}: can read the rates`);
      assert.equal(viewed.body!.data.canManageHours, false, `${name}: cannot manage hours`);
      assert.equal(viewed.body!.data.ltifr, "n/a");
      assert.equal((await call(who, "/api/safety-incidents/hours", hoursRoute.GET as never)).status, 403, `${name}: cannot list hours`);
    }
    assert.equal(await base.safetyHoursWorked.count(), 0, "refused: nothing stored");
    assert.equal((await call("", "/api/safety-incidents/hours", hoursRoute.GET as never)).status, 401, "signed out");

    // ---- no hours yet: n/a, never infinity or 0 ----
    const none1 = await rates(admin.id, P);
    assert.equal(none1.status, 200, JSON.stringify(none1.body));
    assert.equal(none1.body!.data.canManageHours, true, "Admin can manage hours");
    assert.deepEqual([none1.body!.data.counts, none1.body!.data.ltifr, none1.body!.data.trifr, none1.body!.data.hours.needed, none1.body!.data.hours.used, none1.body!.data.hours.source],
      [{ lostTime: 2, recordable: 3 }, "n/a", "n/a", true, null, null], "counts follow the spec; rates n/a without hours");
    assert.match(none1.body!.data.note, /Hours needed/);
    assert.doesNotMatch(JSON.stringify(none1.body), /Infinity|NaN|null,"ltifr"/);

    // ---- entering hours: validation ----
    for (const bad of [{ hours: "0" }, { hours: "0.00" }, { hours: "-5" }, { hours: "abc" }, { hours: "1.234" }, { hours: "" }, { hours: null }, { hours: "1e3" }]) {
      assert.equal((await put(admin.id, { periodStart: "2026-03-01", periodEnd: "2026-03-31", ...bad })).status, 400, `hours ${JSON.stringify(bad)} refused`);
    }
    assert.equal((await put(admin.id, { periodStart: "2026-03-31", periodEnd: "2026-03-01", hours: "10" })).status, 400, "end before start");
    assert.equal((await put(admin.id, { periodStart: "2026-02-30", periodEnd: "2026-03-01", hours: "10" })).status, 400, "not a real date");
    assert.equal((await put(admin.id, { periodStart: "1999-12-01", periodEnd: "2000-01-31", hours: "10" })).status, 400, "PUT: year before 2000");
    assert.equal((await put(admin.id, { periodStart: "2100-12-01", periodEnd: "2101-01-01", hours: "10" })).status, 400, "PUT: year after 2100");
    assert.equal((await rates(admin.id, "from=1999-01-01&to=1999-01-31")).status, 400, "/rates: year before 2000");
    assert.equal((await rates(admin.id, "from=2101-01-01&to=2101-01-31")).status, 400, "/rates: year after 2100");
    assert.equal((await put(admin.id, { periodStart: "2026-10-01", periodEnd: "2026-10-31", hours: "10", projectId: 1 })).status, 400, "non-string projectId is 400");
    assert.equal((await put(admin.id, { periodStart: "2026-10-01", periodEnd: "2026-10-31", hours: "10", projectId: { id: projA.id } })).status, 400, "object projectId is 400");
    assert.equal((await put(admin.id, { periodStart: "2026-03-01", periodEnd: "2026-03-31", hours: "10", projectId: "no-such" })).status, 404, "unknown project");
    assert.equal((await put(admin.id, { periodStart: "2026-03-01", periodEnd: "2026-03-31", hours: "10", projectId: projB.id })).status, 404, "another company's project is not found");
    assert.equal(await base.safetyHoursWorked.count(), 0, "refused writes leave the table empty (including non-string projectId)");

    // ---- enter (Admin), the rates, replace ----
    const first = await put(admin.id, { periodStart: "2026-03-01", periodEnd: "2026-03-31", hours: "1000" });
    assert.deepEqual([first.status, first.body!.data.hours, first.body!.data.version, first.body!.data.projectId], [201, "1000.00", 1, null]);
    const r1 = await rates(admin.id, P);
    assert.deepEqual([r1.body!.data.ltifr, r1.body!.data.trifr, r1.body!.data.hours.used, r1.body!.data.hours.source, r1.body!.data.hours.needed], ["2000.00", "3000.00", "1000.00", "MANUAL", false], "2 x 1e6 / 1000 and 3 x 1e6 / 1000");
    assert.deepEqual(r1.body!.data.hours.auto, [], "no automatic source yet");
    const rev = await put(reviewer.id, { periodStart: "2026-03-01", periodEnd: "2026-03-31", hours: "1500.5", note: "confirmed by the safety reviewer" });
    assert.deepEqual([rev.status, rev.body!.data.hours, rev.body!.data.version], [200, "1500.50", 2], "a safety reviewer may replace it");
    assert.equal(await base.safetyHoursWorked.count(), 1, "replaced, not duplicated");
    const auditsBeforeNoop = await base.auditLog.count({ where: { module: "safety-hours" } });
    const noop = await put(admin.id, { periodStart: "2026-03-01", periodEnd: "2026-03-31", hours: "1500.50", note: "confirmed by the safety reviewer" });
    assert.deepEqual([noop.status, noop.body!.data.hours, noop.body!.data.version], [200, "1500.50", 2], "a no-op replace does not bump the version");
    assert.equal(await base.auditLog.count({ where: { module: "safety-hours" } }), auditsBeforeNoop, "a no-op replace writes no audit row");
    const r2 = await rates(reviewer.id, P);
    assert.deepEqual([r2.body!.data.ltifr, r2.body!.data.trifr], [new Prisma.Decimal(2_000_000).div("1500.5").toDecimalPlaces(2).toFixed(2), new Prisma.Decimal(3_000_000).div("1500.5").toDecimalPlaces(2).toFixed(2)]);
    // a project scope is its own figure and counts only that project's incidents
    assert.deepEqual([(await rates(admin.id, `${P}&projectId=${projA.id}`)).body!.data.ltifr, (await rates(admin.id, `${P}&projectId=${projA.id}`)).body!.data.counts], ["n/a", { lostTime: 1, recordable: 2 }], "project scope: its own hours needed; only that project's incidents");
    assert.equal((await put(admin.id, { periodStart: "2026-03-01", periodEnd: "2026-03-31", hours: "250", projectId: projA.id })).status, 201);
    assert.deepEqual([(await rates(admin.id, `${P}&projectId=${projA.id}`)).body!.data.ltifr, (await rates(admin.id, `${P}&projectId=${projA2.id}`)).body!.data.counts], ["4000.00", { lostTime: 0, recordable: 0 }]);
    assert.equal((await rates(admin.id, `${P}&projectId=${projA2.id}`)).body!.data.ltifr, "n/a", "other project: no hours");
    assert.equal((await rates(admin.id, "from=2026-04-01&to=2026-04-30")).body!.data.ltifr, "n/a", "another period has no figure");
    // a figure with 0 hours that got into the table anyway is n/a, never infinity or 0
    await base.$executeRawUnsafe(`INSERT INTO "SafetyHoursWorked" (id, "companyId", "periodStart", "periodEnd", hours, "enteredById", "updatedAt") VALUES ('sh-zero', '${COMPANY_A}', '2026-05-01', '2026-05-31', 0, '${admin.id}', now())`);
    const zero = await rates(admin.id, "from=2026-05-01&to=2026-05-31");
    assert.deepEqual([zero.body!.data.ltifr, zero.body!.data.trifr, zero.body!.data.hours.needed], ["n/a", "n/a", false], "stored zero hours: n/a");
    await assert.rejects(() => base.$executeRawUnsafe(`INSERT INTO "SafetyHoursWorked" (id, "companyId", "periodStart", "periodEnd", hours, "enteredById", "updatedAt", source) VALUES ('sh-bad', '${COMPANY_A}', '2026-06-01', '2026-06-30', 5, '${admin.id}', now(), 'GUESS')`), /check/i, "unknown source refused by the database");
    await assert.rejects(() => base.$executeRawUnsafe(`INSERT INTO "SafetyHoursWorked" (id, "companyId", "periodStart", "periodEnd", hours, "enteredById", "updatedAt") VALUES ('sh-dup', '${COMPANY_A}', '2026-03-01', '2026-03-31', 5, '${admin.id}', now())`), /23505|unique|duplicate/i, "one company-wide figure per period (partial unique index)");

    // ---- audit ----
    const audits = await base.auditLog.findMany({ where: { module: "safety-hours", entityType: "SafetyHoursWorked" }, orderBy: { createdAt: "asc" } });
    assert.deepEqual(audits.map((a) => a.action), ["hours_entered", "hours_changed", "hours_entered"]);
    assert.equal(audits.every((a) => a.companyId === COMPANY_A), true);
    assert.deepEqual([audits[1].actorId, audits[1].actorRole, JSON.parse(audits[1].beforeValueJson!).hours, JSON.parse(audits[1].afterValueJson!).hours, JSON.parse(audits[1].afterValueJson!).version], [reviewer.id, "MANAGER", "1000.00", "1500.50", 2]);
    assert.equal(JSON.parse(audits[0].afterValueJson!).periodStart, "2026-03-01");

    // ---- tenant isolation ----
    const bList = await call(adminB.id, "/api/safety-incidents/hours", hoursRoute.GET as never);
    assert.deepEqual(bList.body!.data, [], "company B sees none of company A's hours");
    const bRates = await rates(adminB.id, P);
    assert.deepEqual([bRates.body!.data.ltifr, bRates.body!.data.counts], ["n/a", { lostTime: 1, recordable: 1 }], "company B: its own incidents only, and no hours");
    const aFigure = await base.safetyHoursWorked.findFirstOrThrow({ where: { companyId: COMPANY_A, projectId: null, periodStart: new Date("2026-03-01") } });
    assert.equal((await call(adminB.id, `/api/safety-incidents/hours?id=${aFigure.id}`, hoursRoute.DELETE as never, "DELETE")).status, 404, "company B cannot delete A's figure");
    assert.equal(await base.safetyHoursWorked.count({ where: { id: aFigure.id } }), 1);
    assert.equal((await put(adminB.id, { periodStart: "2026-03-01", periodEnd: "2026-03-31", hours: "77" })).status, 201, "B enters its own figure for the same period");
    assert.equal((await rates(admin.id, P)).body!.data.hours.used, "1500.50", "A's figure is untouched by B's");
    assert.equal(await base.safetyHoursWorked.count({ where: { companyId: B } }), 1);
    await assert.rejects(() => base.safetyHoursWorked.create({ data: { companyId: COMPANY_A, projectId: projB.id, periodStart: new Date("2026-07-01"), periodEnd: new Date("2026-07-31"), hours: "5", enteredById: admin.id } }), /foreign key|cfk/i, "the database refuses a project of another company");

    // ---- delete is audited ----
    assert.equal((await call(manager.id, `/api/safety-incidents/hours?id=${aFigure.id}`, hoursRoute.DELETE as never, "DELETE")).status, 403, "a non-reviewer Manager cannot delete");
    assert.equal((await call(admin.id, `/api/safety-incidents/hours?id=${aFigure.id}`, hoursRoute.DELETE as never, "DELETE")).status, 200);
    assert.equal((await rates(admin.id, P)).body!.data.ltifr, "n/a", "deleted: hours needed again");
    const del = await base.auditLog.findFirstOrThrow({ where: { module: "safety-hours", action: "hours_deleted" }, orderBy: { createdAt: "asc" } });
    assert.equal(JSON.parse(del.beforeValueJson!).hours, "1500.50");
    assert.ok(del.afterValueJson === null || del.afterValueJson === "null", "nothing after a delete");

    // ---- Scout F-L2: concurrent replaces do not lose a version bump ----
    assert.equal((await put(admin.id, { periodStart: "2026-08-01", periodEnd: "2026-08-31", hours: "800" })).status, 201);
    const [c1, c2] = await Promise.all([
      put(admin.id, { periodStart: "2026-08-01", periodEnd: "2026-08-31", hours: "801" }),
      put(reviewer.id, { periodStart: "2026-08-01", periodEnd: "2026-08-31", hours: "802" })
    ]);
    const concurrent = await base.safetyHoursWorked.findFirstOrThrow({ where: { companyId: COMPANY_A, projectId: null, periodStart: new Date("2026-08-01") } });
    const concurrentStatuses = [c1.status, c2.status].sort();
    assert.ok(concurrentStatuses[0] === 200 && (concurrentStatuses[1] === 200 || concurrentStatuses[1] === 409), `concurrent replaces: ${c1.status} ${c2.status}`);
    if (concurrentStatuses[1] === 200) {
      assert.equal(concurrent.version, 3, "both concurrent replaces applied under a version lock: 1 -> 2 -> 3");
    } else {
      assert.equal(concurrent.version, 2, "the loser returned 409; the winning bump was not overwritten as a lost update");
    }
    assert.ok(["801.00", "802.00"].includes(concurrent.hours.toFixed(2)));

    // ---- Scout F-L3: parallel DELETEs return 404, not 500 ----
    const doomed = await put(admin.id, { periodStart: "2026-09-01", periodEnd: "2026-09-30", hours: "10" });
    assert.equal(doomed.status, 201);
    const doomedId = doomed.body!.data.id as string;
    const [d1, d2] = await Promise.all([
      call(admin.id, `/api/safety-incidents/hours?id=${doomedId}`, hoursRoute.DELETE as never, "DELETE"),
      call(reviewer.id, `/api/safety-incidents/hours?id=${doomedId}`, hoursRoute.DELETE as never, "DELETE")
    ]);
    assert.deepEqual([d1.status, d2.status].sort(), [200, 404], `parallel deletes: ${d1.status} ${d2.status}`);
    assert.equal(await base.safetyHoursWorked.count({ where: { id: doomedId } }), 0);

    console.log("safety hours passed: formula exact and half-up (3000-case fuzz), zero or missing hours n/a, counts per spec, manual wins, hooks only, Admin/reviewer only, audited, tenant-isolated");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
