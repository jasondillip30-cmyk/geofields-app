// Scout F-RA9 and F-RA10 (qa/redesign-a-ff390f4.md). Local disposable Postgres, synthetic rows only.
//  F-RA9   a plod with 0 metres and 0 work, standby and delay hours is refused (400, plain message), on the server and in the form; no row is written.
//          A day with hours but no metres (standby, delay) still goes in.
//  F-RA10  a second plod for the same date + shift + hole is refused (409) with "Already logged for this shift. Open it to edit.", on create and
//          on an edit that would collide; the other shift, another date or another hole still go in, and saving a report onto itself is fine.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PrismaClient, type UserRole } from "@prisma/client";

import * as reports from "../src/app/api/drilling-reports/route";
import * as reportById from "../src/app/api/drilling-reports/[reportId]/route";
import { DUPLICATE_PLOD_MESSAGE, EMPTY_PLOD_MESSAGE, emptyPlodMessage } from "../src/lib/plod-guards";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

type Handler = (r: never, c?: never) => Promise<Response>;

async function main() {
  // pure rule
  assert.equal(DUPLICATE_PLOD_MESSAGE, "Already logged for this shift. Open it to edit.");
  assert.match(EMPTY_PLOD_MESSAGE, /metres|hours/i);
  assert.doesNotMatch(EMPTY_PLOD_MESSAGE, /totalMetersDrilled|workHours|payload|invalid/i, "plain language");
  assert.equal(emptyPlodMessage({ metres: 0, workHours: 0, standbyHours: 0, delayHours: 0 }), EMPTY_PLOD_MESSAGE);
  assert.equal(emptyPlodMessage({ metres: "0", workHours: "", standbyHours: "0", delayHours: undefined }), EMPTY_PLOD_MESSAGE, "blank counts as 0");
  assert.equal(emptyPlodMessage({ metres: 0, workHours: 0, standbyHours: 3, delayHours: 0 }), null, "a standby day is a real plod");
  assert.equal(emptyPlodMessage({ metres: 0.5, workHours: 0, standbyHours: 0, delayHours: 0 }), null);


  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    const fx = memberFixtures(base);
    const roles: UserRole[] = ["FIELD", "OFFICE"];
    const users = Object.fromEntries(await Promise.all(roles.map(async (r) => [r, await fx.member(COMPANY_A, `rpg-${r.toLowerCase()}`, r)] as const))) as unknown as Record<UserRole, { id: string }>;
    const as = async (role: UserRole, path: string, handler: Handler, method: string, body: unknown, params: Record<string, string> = {}) =>
      fx.json(handler(fx.req(path, await fx.token(users[role].id), method, body) as never, fx.params(params) as never));

    const client = await base.client.create({ data: { companyId: COMPANY_A, name: "Plod Guard Co" } });
    const rig = await base.rig.create({ data: { companyId: COMPANY_A, rigCode: "RPG-RIG", model: "m", serialNumber: "rpg-1", status: "ACTIVE" } as never });
    const project = await base.project.create({ data: { companyId: COMPANY_A, clientId: client.id, name: "Plod Guard Pit", location: "L", startDate: new Date("2020-01-01"), status: "ACTIVE", assignedRigId: rig.id, contractRatePerM: 10 } as never });
    await base.user.update({ where: { id: users.FIELD.id }, data: { currentAssignment: "RPG-RIG" } });
    const plod = (over: Record<string, unknown>) => ({
      date: "2026-12-04", shift: "DAY", projectId: project.id, rigId: rig.id, holeNumber: "RPG-H1", areaLocation: "L",
      fromMeter: 0, toMeter: 0, totalMetersDrilled: 0, workHours: 0, standbyHours: 0, delayHours: 0, rigMoves: 0, ...over
    });
    const post = (body: unknown, role: UserRole = "FIELD") => as(role, "/api/drilling-reports", reports.POST as never, "POST", body);
    const count = () => base.drillReport.count({ where: { projectId: project.id } });

    const failures: string[] = [];
    const check = async (label: string, fn: () => Promise<void>) => {
      try { await fn(); } catch (error) { failures.push(`${label}: ${(error as Error).message.split("\n")[0]}`); }
    };

    // the form says it before sending (same message), and shows the server's 409 text
    await check("F-RA9 form checks before the POST", async () => {
      const save = readFileSync("src/app/drilling-reports/drilling-reports-page-save.ts", "utf8");
      assert.match(save, /emptyPlodMessage\(/, "form: client-side empty check");
      assert.ok(save.indexOf("emptyPlodMessage(") < save.indexOf('fetch("/api/drilling-reports"'), "form: checked before the POST");
    });

    // F-RA9
    await check("F-RA9 empty plod refused", async () => {
      const before = await count();
      const res = await post(plod({}));
      assert.equal(res.status, 400, `status ${res.status}`);
      assert.equal(res.body!.message, EMPTY_PLOD_MESSAGE);
      assert.equal(await count(), before, "no row written");
    });
    await check("F-RA9 standby-only day accepted", async () => {
      const res = await post(plod({ holeNumber: "RPG-H2", standbyHours: 4 }));
      assert.equal(res.status, 201, JSON.stringify(res.body).slice(0, 160));
    });

    // F-RA10
    let dayId = "";
    let nightId = "";
    await check("F-RA10 first Day plod accepted", async () => {
      const res = await post(plod({ toMeter: 3, totalMetersDrilled: 3, workHours: 0.5 }));
      assert.equal(res.status, 201, JSON.stringify(res.body).slice(0, 160));
      dayId = res.body!.data.id;
    });
    await check("F-RA10 same date+shift+hole refused", async () => {
      const before = await count();
      const res = await post(plod({ fromMeter: 3, toMeter: 6, totalMetersDrilled: 3, workHours: 0.5 }));
      assert.equal(res.status, 409, `status ${res.status} ${JSON.stringify(res.body).slice(0, 120)}`);
      assert.equal(res.body!.message, DUPLICATE_PLOD_MESSAGE);
      assert.equal(res.body!.existingReportId, dayId, "points at the report to open");
      assert.equal(await count(), before, "no row written");
    });
    await check("F-RA10 hole matched without case or spaces", async () => {
      const res = await post(plod({ holeNumber: " rpg-h1 ", fromMeter: 3, toMeter: 6, totalMetersDrilled: 3, workHours: 0.5 }));
      assert.equal(res.status, 409, `status ${res.status}`);
    });
    await check("F-RA10 same hole as someone else's plod refused too (Office)", async () => {
      const res = await post(plod({ fromMeter: 3, toMeter: 6, totalMetersDrilled: 3, workHours: 0.5 }), "OFFICE");
      assert.equal(res.status, 409, `status ${res.status}`);
    });
    await check("F-RA10 Night shift accepted", async () => {
      const res = await post(plod({ shift: "NIGHT", fromMeter: 3, toMeter: 6, totalMetersDrilled: 3, workHours: 1 }));
      assert.equal(res.status, 201, JSON.stringify(res.body).slice(0, 160));
      nightId = res.body!.data.id;
    });
    await check("F-RA10 next date accepted", async () => {
      const res = await post(plod({ date: "2026-12-05", fromMeter: 6, toMeter: 8, totalMetersDrilled: 2, workHours: 1 }));
      assert.equal(res.status, 201, JSON.stringify(res.body).slice(0, 160));
    });
    await check("F-RA10 edit onto itself is fine", async () => {
      const res = await as("FIELD", `/api/drilling-reports/${dayId}`, reportById.PATCH as never, "PATCH", plod({ toMeter: 3, totalMetersDrilled: 3, workHours: 1, holeContinuityOverrideReason: "earlier shift" }), { reportId: dayId });
      assert.equal(res.status, 200, JSON.stringify(res.body).slice(0, 160));
    });
    await check("F-RA10 edit that collides is refused", async () => {
      const res = await as("FIELD", `/api/drilling-reports/${nightId}`, reportById.PATCH as never, "PATCH", plod({ shift: "DAY", fromMeter: 3, toMeter: 6, totalMetersDrilled: 3, workHours: 1 }), { reportId: nightId });
      assert.equal(res.status, 409, `status ${res.status} ${JSON.stringify(res.body).slice(0, 120)}`);
      assert.equal(res.body!.message, DUPLICATE_PLOD_MESSAGE);
    });
    await check("F-RA9 edit to an empty plod is refused", async () => {
      const res = await as("FIELD", `/api/drilling-reports/${nightId}`, reportById.PATCH as never, "PATCH", plod({ shift: "NIGHT", fromMeter: 3, toMeter: 3 }), { reportId: nightId });
      assert.equal(res.status, 400, `status ${res.status}`);
      assert.equal(res.body!.message, EMPTY_PLOD_MESSAGE);
    });

    if (failures.length) {
      console.error(`redesign plod guards: ${failures.length} check(s) failed:\n- ${failures.join("\n- ")}`);
      process.exitCode = 1;
      return;
    }
    console.log("redesign plod guards: ok (empty plod refused; duplicate date+shift+hole refused on create and edit)");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
