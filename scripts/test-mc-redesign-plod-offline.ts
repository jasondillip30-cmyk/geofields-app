// Scout F-RA11 (qa/redesign-a-ff390f4.md, Re-test ce5afa3): the empty-plod and duplicate-plod guards also apply to an OFFLINE sync with a new
// Idempotency-Key. Local disposable Postgres, synthetic rows only.
//  server  a new-key sync of a 0 m / 0 h plod is 400 with the empty message; a new-key sync for an already-logged date + shift + hole is 409 with
//          the F-RA10 message; no row is written; a same-key replay still answers 200 {replayed:true}; a real first sync still goes in (201).
//  client  public/offline-drilling.js: a 400 or 409 puts the queued report in "review" (kept, with the server's message, never retried by sync()),
//          the next waiting report still goes out, and a 0/0 report is refused on the phone before it is queued, with the same words.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";

import * as reports from "../src/app/api/drilling-reports/route";
import * as offlineSetup from "../src/app/api/offline-drilling/route";
import { DUPLICATE_PLOD_MESSAGE, EMPTY_PLOD_MESSAGE } from "../src/lib/plod-guards";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  const failures: string[] = [];
  const check = async (label: string, fn: () => Promise<void> | void) => {
    try { await fn(); } catch (error) { failures.push(`${label}: ${(error as Error).message.split("\n")[0]}`); }
  };
  try {
    const fx = memberFixtures(base);
    const field = await fx.member(COMPANY_A, "rpo-field", "FIELD");
    const token = await fx.token(field.id);
    const client = await base.client.create({ data: { companyId: COMPANY_A, name: "Plod Offline Co" } });
    const rig = await base.rig.create({ data: { companyId: COMPANY_A, rigCode: "RPO-RIG", model: "m", serialNumber: "rpo-1", status: "ACTIVE" } as never });
    const project = await base.project.create({ data: { companyId: COMPANY_A, clientId: client.id, name: "Plod Offline Pit", location: "L", startDate: new Date("2020-01-01"), status: "ACTIVE", assignedRigId: rig.id, contractRatePerM: 10 } as never });
    await base.projectBillingRateItem.create({ data: { companyId: COMPANY_A, projectId: project.id, itemCode: "METERS", label: "Drilling", unit: "meter", unitRate: 10 } as never });
    await base.user.update({ where: { id: field.id }, data: { currentAssignment: "RPO-RIG" } });

    const kitRes = await fx.json(offlineSetup.GET(fx.req("/api/offline-drilling", token, "GET", undefined) as never));
    assert.equal(kitRes.status, 200, `offline setup ${kitRes.status}`);
    const billingVersion = kitRes.body!.projects.find((p: { id: string }) => p.id === project.id).billingVersion;
    const payload = (over: Record<string, unknown> = {}) => ({
      offlineOwnerId: field.id, offlineBillingVersion: billingVersion, projectId: project.id, rigId: rig.id,
      date: "2026-12-04", shift: "DAY", holeNumber: "RPO-H1", areaLocation: "L", fromMeter: 0, toMeter: 0,
      workHours: 0, standbyHours: 0, rigMoves: 0, delayHours: 0, ...over
    });
    const sync = async (body: unknown, key = randomUUID()) =>
      fx.json(reports.POST(new NextRequest("http://localhost/api/drilling-reports", {
        method: "POST", headers: { cookie: "gf_session=" + token, "content-type": "application/json", "Idempotency-Key": key, "x-forwarded-for": "192.0.2.77" }, body: JSON.stringify(body)
      }) as never));
    const count = () => base.drillReport.count({ where: { projectId: project.id } });

    await check("F-RA11 new-key empty plod is refused", async () => {
      const before = await count();
      const res = await sync(payload());
      assert.equal(res.status, 400, `status ${res.status} ${JSON.stringify(res.body).slice(0, 120)}`);
      assert.equal(res.body!.message, EMPTY_PLOD_MESSAGE);
      assert.equal(await count(), before, "no row written");
    });
    await check("F-RA11 hours-only offline plod still goes in", async () => {
      const res = await sync(payload({ holeNumber: "RPO-H2", standbyHours: 3 }));
      assert.equal(res.status, 201, `status ${res.status} ${JSON.stringify(res.body).slice(0, 120)}`);
    });
    const firstKey = randomUUID();
    await check("F-RA11 first offline sync of a real plod goes in", async () => {
      const res = await sync(payload({ toMeter: 8, workHours: 2 }), firstKey);
      assert.equal(res.status, 201, `status ${res.status} ${JSON.stringify(res.body).slice(0, 120)}`);
    });
    await check("F-RA11 same key replays 200 (no new row)", async () => {
      const before = await count();
      const res = await sync(payload({ toMeter: 8, workHours: 2 }), firstKey);
      assert.equal(res.status, 200);
      assert.equal(res.body!.replayed, true);
      assert.equal(await count(), before);
    });
    await check("F-RA11 new key, same date+shift+hole is refused (with a continuity override so continuity cannot hide it)", async () => {
      const before = await count();
      const res = await sync(payload({ fromMeter: 8, toMeter: 17, workHours: 2, holeContinuityOverrideReason: "second pass" }));
      assert.equal(res.status, 409, `status ${res.status} ${JSON.stringify(res.body).slice(0, 120)}`);
      assert.equal(res.body!.message, DUPLICATE_PLOD_MESSAGE);
      assert.equal(await count(), before, "no row written");
    });
    await check("F-RA11 the other shift is still accepted offline", async () => {
      const res = await sync(payload({ shift: "NIGHT", fromMeter: 8, toMeter: 12, workHours: 2 }));
      assert.equal(res.status, 201, `status ${res.status} ${JSON.stringify(res.body).slice(0, 160)}`);
    });

    // ---- the phone's queue ----
    const js = readFileSync("public/offline-drilling.js", "utf8");
    await check("F-RA11 client: 400 and 409 become 'review', keep the report and show the server's message", () => {
      assert.match(js, /\[400, 404, 409, 422\]\.includes\(response\.status\)/);
      assert.match(js, /\.\.\.row, status: "review",\s*error: result\?\.message/, "the queued row is kept whole, with the server message");
      assert.match(js, /row\.status === "review" \? row\.error/, "the message is shown on the queued report");
      assert.match(js, /const rows = \(await entries\(owner\)\)\.filter\(\(row\) => row\.status === "waiting"\)/, "only 'waiting' rows are sent, so a review row is never retried");
    });
    await check("F-RA11 client: a refused report does not stop the next one", () => {
      assert.match(js, /response\.status === 400 \|\| response\.status === 409\) continue;/, "400/409 move on to the next waiting report");
    });
    await check("F-RA11 client: a 0 m / 0 h report is refused on the phone before it is queued, with the server's words", () => {
      assert.ok(js.includes(JSON.stringify(EMPTY_PLOD_MESSAGE)), "same empty-plod words as the server");
      assert.ok(js.includes(JSON.stringify(DUPLICATE_PLOD_MESSAGE)), "same already-logged words as the server (used when the server answers without a message)");
      assert.ok(js.indexOf("emptyPlodWords") > 0 && js.indexOf("emptyPlodWords(payload)") < js.indexOf('status: "waiting"'), "checked before the report is saved to the queue");
    });

    if (failures.length) {
      console.error(`redesign plod offline: ${failures.length} check(s) failed:\n- ${failures.join("\n- ")}`);
      process.exitCode = 1;
      return;
    }
    console.log("redesign plod offline: ok (offline sync refuses an empty and a duplicate plod; the phone keeps the report for review)");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
