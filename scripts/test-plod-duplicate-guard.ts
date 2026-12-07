// OP-1 (Scout SIQT-41): concurrent syncs of the same plod (project + hole + date + shift) must leave exactly ONE DrillReport row,
// and the other senders must get a clear, non-lossy answer. Disposable DB on the :55720 throwaway cluster only, synthetic data.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { NextRequest } from "next/server";
import { GET } from "../src/app/api/offline-drilling/route";
import { POST } from "../src/app/api/drilling-reports/route";
import { PATCH } from "../src/app/api/drilling-reports/[reportId]/route";
import { signSessionToken } from "../src/lib/auth/session";
import { prisma } from "../src/lib/prisma";
import { Prisma } from "@prisma/client";
import { lockPlodHole, plodKeyOf } from "../src/lib/plod-duplicate-guard";

type Actor = { id: string; role: string; email: string; fullName: string };

async function main() {
  const url = new URL(process.env.DATABASE_URL || "http://invalid");
  assert.equal(process.env.GEOFIELDS_PLOD_DUP_TEST, "1");
  assert.equal(url.protocol, "postgresql:");
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.port, "55720", "Only the throwaway cluster on :55720 may be used.");
  assert.equal(url.pathname, "/geofields_plod_dup_test");
  assert.equal(url.search, "");
  const [db] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
  assert.equal(db.name, "geofields_plod_dup_test");
  assert.equal(await prisma.user.count(), 0, "Use an empty disposable database.");

  const mk = (n: string, role: "FIELD" | "OFFICE" = "FIELD") => prisma.user.create({ data: { fullName: `Dup QA ${n}`, email: `dup-${n}@example.invalid`, role, passwordHash: "not-a-login" } });
  const [userA, userB, office] = [await mk("a"), await mk("b"), await mk("office", "OFFICE")];
  const client = await prisma.client.create({ data: { name: "Synthetic client" } });
  const rig = await prisma.rig.create({ data: { rigCode: "DUP-01", serialNumber: "DUP-01", model: "QA", status: "ACTIVE" } });
  const project = await prisma.project.create({ data: {
    name: "Dup QA Project", clientId: client.id, assignedRigId: rig.id, location: "QA", startDate: new Date("2025-01-01"), status: "ACTIVE"
  } });
  await prisma.projectBillingRateItem.create({ data: { projectId: project.id, itemCode: "METERS", label: "Drilling", unit: "meter", unitRate: 120 } });

  const tokens = new Map<string, string>();
  async function token(actor: Actor) {
    const cached = tokens.get(actor.id);
    if (cached) return cached;
    const value = await signSessionToken({ userId: actor.id, role: actor.role as never, email: actor.email, name: actor.fullName });
    tokens.set(actor.id, value);
    return value;
  }
  async function request(actor: Actor, body?: object, key?: string) {
    return new NextRequest("http://localhost/api/" + (body ? "drilling-reports" : "offline-drilling"), {
      method: body ? "POST" : "GET",
      headers: { cookie: "gf_session=" + (await token(actor)), "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {})
    });
  }
  const kit = await (await GET(await request(userA))).json();
  const billingVersion = kit.projects[0].billingVersion as string;
  const offlinePayload = (actor: Actor, over: Record<string, unknown> = {}) => ({
    offlineOwnerId: actor.id, offlineBillingVersion: billingVersion, projectId: project.id, rigId: rig.id,
    date: "2026-11-12", shift: "NIGHT", holeNumber: "QA-01", areaLocation: "QA", fromMeter: 0, toMeter: 12,
    workHours: 2, standbyHours: 0, rigMoves: 0, delayHours: 0, totalMetersDrilled: 0, ...over
  });
  const send = async (actor: Actor, body: object, key: string | null = randomUUID()) => {
    const response = await POST(await request(actor, body, key ?? undefined));
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };
  const rows = (holeNumber?: string) => prisma.drillReport.count({ where: { projectId: project.id, ...(holeNumber ? { holeNumber } : {}) } });
  const statuses = (results: Array<{ status: number }>) => results.map((r) => r.status).sort().join(",");
  const reset = async () => { await prisma.offlineDrillingSubmission.deleteMany(); await prisma.auditLog.deleteMany(); await prisma.drillReport.deleteMany(); };

  // 1. One user, two devices: 8 concurrent syncs of the same plod, each with its own Idempotency-Key.
  await reset();
  let results = await Promise.all(Array.from({ length: 8 }, () => send(userA, offlinePayload(userA))));
  console.log(`[1] same user, 8 keys, same plod: rows=${await rows()} statuses=${statuses(results)}`);
  assert.equal(await rows(), 1, "exactly one DrillReport row");
  assert.equal(statuses(results), "200,200,200,200,200,200,200,201", "one create, the rest are already-synced successes");
  const ids = new Set(results.map((r) => r.body.reportId));
  assert.equal(ids.size, 1, "every sender is told the same report id");
  assert.equal(results.filter((r) => r.body.replayed === true).length, 7);
  assert.equal(await prisma.auditLog.count(), 1, "one audit entry");
  assert.equal(await prisma.offlineDrillingSubmission.count(), 8, "every device key is bound to the one report, so a lost-response retry replays");
  assert.equal((await prisma.drillReport.findFirstOrThrow()).totalMetersDrilled, 12);

  // 2. Two users, same plod: exactly one row; the other user keeps their copy (409 -> review), the id of A's report is not disclosed to B.
  await reset();
  results = await Promise.all(Array.from({ length: 8 }, (_, i) => send(i % 2 ? userB : userA, offlinePayload(i % 2 ? userB : userA))));
  const byB = results.filter((_, i) => i % 2);
  console.log(`[2] two users, same plod: rows=${await rows()} statuses=${statuses(results)}`);
  assert.equal(await rows(), 1);
  const winner = (await prisma.drillReport.findFirstOrThrow()).submittedById;
  for (const [i, r] of results.entries()) {
    const actor = i % 2 ? userB : userA;
    if (actor.id === winner) assert.ok([200, 201].includes(r.status), `winner's own sends succeed (${r.status})`);
    else { assert.equal(r.status, 409); assert.match(r.body.message, /already/i); assert.equal(r.body.existingReportId, undefined); }
  }
  assert.ok(byB.length === 4);

  // 3. Same plod, different figures, concurrently: one row; the rest get 409 so the phone keeps them for review (never silently dropped).
  await reset();
  results = await Promise.all(Array.from({ length: 8 }, (_, i) => send(userA, offlinePayload(userA, { toMeter: 10 + i }))));
  console.log(`[3] same user, different figures: rows=${await rows()} statuses=${statuses(results)}`);
  assert.equal(await rows(), 1);
  assert.equal(statuses(results), "201,409,409,409,409,409,409,409");

  // 4. Same key x8 still works as before.
  await reset();
  const sameKey = randomUUID();
  results = await Promise.all(Array.from({ length: 8 }, () => send(userA, offlinePayload(userA), sameKey)));
  console.log(`[4] same key x8: rows=${await rows()} statuses=${statuses(results)}`);
  assert.equal(await rows(), 1);
  assert.equal(statuses(results), "200,200,200,200,200,200,200,201");
  assert.equal(await prisma.offlineDrillingSubmission.count(), 1);

  // 5. Sequential: identical -> success replay; changed figures -> 409; hole spelling (case/outer spaces) is the same hole.
  await reset();
  assert.equal((await send(userA, offlinePayload(userA))).status, 201);
  const again = await send(userA, offlinePayload(userA));
  assert.equal(again.status, 200); assert.equal(again.body.replayed, true);
  assert.equal((await send(userA, offlinePayload(userA, { toMeter: 20 }))).status, 409);
  // Same hole spelt differently is a different payload: it cannot be proven identical, so the phone keeps it for review (409).
  assert.equal((await send(userA, offlinePayload(userA, { holeNumber: "  qa-01 " }))).status, 409);
  assert.equal((await send(userA, offlinePayload(userA, { holeNumber: " Qa-01", toMeter: 30 }))).status, 409);
  assert.equal(await rows(), 1);
  console.log("[5] sequential duplicates: identical -> 200 replayed, changed or respelt -> 409, case/space variants match the key: 1 row");

  // 6. Online (no Idempotency-Key, Office role): a second submit of the same plod is refused with a plain message.
  await reset();
  const online = { projectId: project.id, rigId: rig.id, date: "2026-11-12", shift: "DAY", holeNumber: "QA-02", areaLocation: "QA", fromMeter: 0, toMeter: 5, workHours: 2, totalMetersDrilled: 5 };
  const onlineResults = await Promise.all(Array.from({ length: 6 }, () => send(office, online, null)));
  console.log(`[6] online x6: rows=${await rows()} statuses=${statuses(onlineResults)}`);
  assert.equal(await rows(), 1);
  assert.equal(statuses(onlineResults), "201,409,409,409,409,409");

  // 7. Different shift, date or hole is a different plod; no shift means no key (legacy online reports are not blocked here).
  // Same-hole plods continue the depth (0-12, 12-20, 20-30) and are sent one after another: since the Codex review (H4) the hole's
  // depth continuity is re-checked under the hole lock, so same-hole sends that both start at 0 can no longer both be billed.
  await reset();
  const variants = [
    offlinePayload(userA),
    offlinePayload(userA, { shift: "DAY", fromMeter: 12, toMeter: 20 }),
    offlinePayload(userA, { date: "2026-11-13", fromMeter: 20, toMeter: 30 }),
    offlinePayload(userA, { holeNumber: "QA-09" })
  ];
  results = [];
  for (const v of variants) results.push(await send(userA, v));
  assert.equal(statuses(results), "201,201,201,201");
  assert.equal(await rows(), 4);
  const legacy = { ...online, holeNumber: "QA-LEGACY", shift: undefined };
  assert.equal((await send(office, legacy, null)).status, 201);
  assert.equal((await send(office, { ...legacy, fromMeter: 5, toMeter: 9, totalMetersDrilled: 4 }, null)).status, 201);
  console.log("[7] different shift/date/hole not blocked; legacy no-shift reports not blocked");

  // 8. Many different plods at once do not block each other.
  await reset();
  results = await Promise.all(Array.from({ length: 12 }, (_, i) => send(userA, offlinePayload(userA, { holeNumber: `QA-${100 + i}` }))));
  assert.equal(statuses(results), Array(12).fill(201).join(","));
  assert.equal(await rows(), 12);
  console.log("[8] 12 distinct plods concurrently: 12 rows");

  // 9. A plod rejected by the office is edited, not re-sent: the phone is told 409 (kept for review), never "received".
  await reset();
  const first = await send(userA, offlinePayload(userA));
  assert.equal(first.status, 201);
  await prisma.drillReport.update({ where: { id: first.body.reportId }, data: { approvalStatus: "REJECTED" } });
  assert.equal((await send(userA, offlinePayload(userA))).status, 409);
  assert.equal(await rows(), 1);
  console.log("[9] re-send of an office-rejected plod: 409, 1 row");

  // 10. If another transaction holds the plod's lock too long, the send gets a retryable 503 (phone keeps it waiting) and nothing is written.
  await reset();
  const key10 = plodKeyOf({ projectId: project.id, holeNumber: "QA-01", date: "2026-11-12", shift: "NIGHT" });
  assert.ok(key10);
  let release: () => void = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  let locked: () => void = () => {};
  const lockTaken = new Promise<void>((resolve) => { locked = resolve; });
  const holder = prisma.$transaction(async (tx) => { await lockPlodHole(tx, key10!); locked(); await held; }, { timeout: 20000 });
  await lockTaken;
  const t0 = Date.now();
  const blocked = await send(userA, offlinePayload(userA));
  const waited = Date.now() - t0;
  release(); await holder;
  console.log(`[10] lock held by another transaction: status=${blocked.status} after ${waited} ms, rows=${await rows()}`);
  assert.equal(blocked.status, 503);
  assert.ok(waited >= 2500 && waited < 6000, `bounded wait (${waited} ms)`);
  assert.equal(await rows(), 0);
  assert.equal(await prisma.offlineDrillingSubmission.count(), 0);
  assert.equal((await send(userA, offlinePayload(userA))).status, 201, "the same plod goes through once the lock is free");

  // 13. The 3 s lock wait must not leak into the rest of the transaction or the pooled session: after the lock is taken the setting is back.
  const [{ s: sessionBefore }] = await prisma.$queryRaw<Array<{ s: string }>>`SELECT current_setting('lock_timeout') AS s`;
  const inTx = await prisma.$transaction(async (tx) => {
    await lockPlodHole(tx, key10!);
    const [{ s }] = await tx.$queryRaw<Array<{ s: string }>>`SELECT current_setting('lock_timeout') AS s`;
    return s;
  });
  const [{ s: sessionAfter }] = await prisma.$queryRaw<Array<{ s: string }>>`SELECT current_setting('lock_timeout') AS s`;
  console.log(`[13] lock_timeout before=${sessionBefore} inside tx after lock=${inTx} after commit=${sessionAfter}`);
  assert.equal(inTx, sessionBefore);
  assert.equal(sessionAfter, sessionBefore);

  // 11. Editing a plod into another plod's key is refused (409), also when two edits race; editing a plod without changing its key is fine.
  await reset();
  const target = await send(userA, offlinePayload(userA, { holeNumber: "QA-01" }));
  const moverY = await send(userA, offlinePayload(userA, { holeNumber: "QA-02" }));
  const moverZ = await send(userA, offlinePayload(userA, { holeNumber: "QA-03" }));
  assert.deepEqual([target.status, moverY.status, moverZ.status], [201, 201, 201]);
  const edit = async (reportId: string, over: Record<string, unknown>) => {
    const { offlineOwnerId: _o, offlineBillingVersion: _b, ...base } = offlinePayload(userA, { totalMetersDrilled: 12, billableLines: [], ...over });
    const response = await PATCH(new NextRequest("http://localhost/api/drilling-reports/" + reportId, {
      method: "PATCH", headers: { cookie: "gf_session=" + (await token(userA)), "Content-Type": "application/json" }, body: JSON.stringify(base)
    }), { params: Promise.resolve({ reportId }) });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  assert.equal((await edit(moverY.body.reportId, { holeNumber: "QA-02", workHours: 3 })).status, 200, "edit that keeps its key");
  const clash = await edit(moverY.body.reportId, { holeNumber: " qa-01 " });
  assert.equal(clash.status, 409);
  assert.match(clash.body.message, /already logged/i);
  const racing = await Promise.all([edit(moverY.body.reportId, { holeNumber: "QA-50" }), edit(moverZ.body.reportId, { holeNumber: "qa-50" })]);
  console.log(`[11] edit collisions: clash=${clash.status} race=${statuses(racing)} rows=${await rows()}`);
  assert.equal(statuses(racing), "200,409");
  const keys = await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM "DrillReport" GROUP BY lower(btrim("holeNumber")), "date"::date, shift HAVING count(*) > 1`;
  assert.equal(keys.length, 0, "no duplicate group after the edits");

  // 12. Backstop: a writer that does not take the app lock (a script, another release) commits the same key between our check and our
  // insert. The unique index (migration *_drillreport_unique_plod_key) refuses our insert; the route must answer as for any duplicate.
  const [{ n: indexed }] = await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM pg_indexes WHERE indexname = 'DrillReport_plod_key_unique'`;
  if (Number(indexed) === 1) {
    const slowWriter = async (holeNumber: string, whileWaiting: () => Promise<unknown>) => {
      let done: () => void = () => {};
      const gate = new Promise<void>((resolve) => { done = resolve; });
      let inserted: () => void = () => {};
      const ready = new Promise<void>((resolve) => { inserted = resolve; });
      const writer = prisma.$transaction(async (tx) => {
        await tx.$executeRaw`INSERT INTO "DrillReport"(id,date,shift,"clientId","projectId","rigId","holeNumber","areaLocation","fromMeter","toMeter","totalMetersDrilled","workHours","updatedAt")
          VALUES (${"slow-" + holeNumber}, '2026-11-12', 'NIGHT', ${client.id}, ${project.id}, ${rig.id}, ${holeNumber}, 'A', 0, 12, 12, 2, now())`;
        inserted(); await gate;
      }, { timeout: 20000 });
      await ready;
      const pending = whileWaiting();
      await new Promise((resolve) => setTimeout(resolve, 700));
      done(); await writer;
      return pending;
    };
    await reset();
    const backstopPost = await slowWriter("QA-60", () => send(userA, offlinePayload(userA, { holeNumber: "QA-60" }))) as { status: number; body: { replayed?: boolean; reportId?: string } };
    console.log(`[12a] POST loses to an unlocked writer: status=${backstopPost.status} replayed=${backstopPost.body?.replayed} rows=${await rows()}`);
    assert.equal(await rows(), 1);
    assert.equal(backstopPost.status, 409, "the unlocked writer has no submitter, so this is a refusal the phone keeps for review");
    await reset();
    const mover = await send(userA, offlinePayload(userA, { holeNumber: "QA-61" }));
    const backstopPatch = await slowWriter("QA-62", () => edit(mover.body.reportId, { holeNumber: "QA-62" })) as { status: number };
    console.log(`[12b] PATCH loses to an unlocked writer: status=${backstopPatch.status} rows=${await rows()}`);
    assert.equal(backstopPatch.status, 409);
    assert.equal(await rows(), 2);
  } else console.log("[12] skipped: the unique index is not installed on this DB");


  // Codex astra/high review findings (15-18).
  // 15 (H1). Same account, same depths and hours, but different comments or billing quantities: the phone must not be told
  // "already received" (it would drop data the server never saved). Only a byte-identical payload is a resend.
  await reset();
  results = await Promise.all([
    send(userA, offlinePayload(userA, { comments: "phone notes" })),
    send(userA, offlinePayload(userA, { comments: "tablet notes" }))
  ]);
  console.log(`[15] same figures, different comments: rows=${await rows()} statuses=${statuses(results)}`);
  assert.equal(await rows(), 1);
  assert.equal(statuses(results), "201,409");
  assert.equal((await send(userA, offlinePayload(userA, { manualQuantities: { METERS: 99 } }))).status, 409);

  // 16 (H3). A lost-response retry whose report no longer exists must not be told "received".
  await reset();
  const lostKey = randomUUID();
  const lost = await send(userA, offlinePayload(userA), lostKey);
  assert.equal(lost.status, 201);
  await prisma.auditLog.deleteMany();
  await prisma.drillReport.delete({ where: { id: lost.body.reportId } });
  const ghost = await send(userA, offlinePayload(userA), lostKey);
  console.log(`[16] replay of a key whose report is gone: status=${ghost.status}`);
  assert.equal(ghost.status, 409);

  // 17 (H4). A Day and a Night plod sent at the same moment from the same start depth would bill the same metres twice.
  // Continuity is re-checked under a per-hole lock, so one is saved and the other is kept on the phone for review.
  await reset();
  results = await Promise.all([
    send(userA, offlinePayload(userA, { holeNumber: "QA-70", shift: "DAY" })),
    send(userA, offlinePayload(userA, { holeNumber: "QA-70", shift: "NIGHT" }))
  ]);
  console.log(`[17] concurrent day+night from the same start depth: rows=${await rows()} statuses=${statuses(results)}`);
  assert.equal(await rows(), 1);
  assert.equal(statuses(results), "201,400");

  // 18 (M5). An edit that leaves out the shift keeps the stored shift, so it must still be checked against the destination key.
  await reset();
  const keep = await send(userA, offlinePayload(userA, { holeNumber: "QA-80" }));
  const moving = await send(userA, offlinePayload(userA, { holeNumber: "QA-81", fromMeter: 12, toMeter: 20 }));
  const noShiftEdit = await edit(moving.body.reportId, { holeNumber: "QA-80", fromMeter: 12, toMeter: 20, totalMetersDrilled: 8, shift: undefined });
  console.log(`[18] edit without shift into another plod's key: status=${noShiftEdit.status} rows=${await rows()}`);
  assert.equal(keep.status, 201);
  assert.equal(noShiftEdit.status, 409);
  const dupKeys18 = await prisma.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM "DrillReport" GROUP BY lower(btrim("holeNumber")), "date"::date, shift HAVING count(*) > 1`;
  assert.equal(dupKeys18.length, 0);

  // 19 (Sentinel P3). Many waiters on one stuck hole must not surface as an uncaught 500 (Prisma P2028/P2024), and a send
  // for a different hole must still be answered promptly (not queued behind the stuck lock or a drained pool).
  await reset();
  const stuck19 = { projectId: project.id, holeNumber: "QA-STUCK" };
  let release19: () => void = () => {};
  const held19 = new Promise<void>((resolve) => { release19 = resolve; });
  let locked19: () => void = () => {};
  const lockTaken19 = new Promise<void>((resolve) => { locked19 = resolve; });
  const holder19 = prisma.$transaction(async (tx) => { await lockPlodHole(tx, stuck19); locked19(); await held19; }, { timeout: 20000 });
  await lockTaken19;
  const safeSend = async (actor: Actor, body: object) => {
    try {
      return await send(actor, body);
    } catch (error) {
      return { status: 500, body: { message: error instanceof Error ? error.message : String(error) } };
    }
  };
  const waiterCount = 24;
  const waiterPromises = Array.from({ length: waiterCount }, () => safeSend(userA, offlinePayload(userA, { holeNumber: "QA-STUCK" })));
  await new Promise((resolve) => setTimeout(resolve, 300));
  const otherStarted = Date.now();
  const other = await safeSend(userA, offlinePayload(userA, { holeNumber: "QA-FREE" }));
  const otherMs = Date.now() - otherStarted;
  const waiters19 = await Promise.all(waiterPromises);
  release19();
  await holder19;
  const all19 = [other, ...waiters19];
  const codes19 = all19.map((r) => r.status).sort((a, b) => a - b);
  console.log(`[19] stuck-hole waiters x${waiterCount}: other=${other.status} in ${otherMs} ms, statuses=${codes19.join(",")} rows=${await rows()}`);
  assert.equal(other.status, 201, "an unrelated hole must still save");
  assert.ok(otherMs < 1500, `unrelated hole answered promptly (${otherMs} ms)`);
  assert.equal(codes19.filter((s) => s === 500).length, 0, "no uncaught 500 (P2028/P2024 must be 503)");
  assert.ok(waiters19.every((r) => r.status === 503), "waiters on the stuck hole are retryable 503");
  assert.equal(await rows("QA-STUCK"), 0);
  assert.equal(await rows("QA-FREE"), 1);

  // 20 (Sentinel P4). A P2024 thrown from a pre-transaction query (canSyncOfflineDrilling's user.findUnique on POST,
  // or the report lookup on PATCH) must be a retryable 503 with Retry-After, not an uncaught 500.
  await reset();
  const poolBusy = () => new Prisma.PrismaClientKnownRequestError(
    "Timed out fetching a new connection from the connection pool.",
    { code: "P2024", clientVersion: "test" }
  );
  async function withThrownFindUnique(
    delegate: { findUnique: (...args: never[]) => Promise<unknown> },
    run: () => Promise<{ status: number; retryAfter: string | null }>
  ) {
    const original = delegate.findUnique;
    delegate.findUnique = (async () => { throw poolBusy(); }) as typeof original;
    try {
      return await run();
    } finally {
      delegate.findUnique = original;
    }
  }
  const catchPoolError = async (work: () => Promise<Response>) => {
    try {
      const response = await work();
      return { status: response.status, retryAfter: response.headers.get("Retry-After") };
    } catch (error) {
      return { status: 500, retryAfter: null, message: error instanceof Error ? error.message : String(error) };
    }
  };
  const postP2024 = await withThrownFindUnique(prisma.user, () =>
    catchPoolError(async () => POST(await request(userA, offlinePayload(userA), randomUUID())))
  );
  console.log(`[20] pre-transaction P2024 on POST: status=${postP2024.status} retryAfter=${postP2024.retryAfter}`);
  assert.equal(postP2024.status, 503, "POST must map a pre-transaction P2024 to 503, not 500");
  assert.equal(postP2024.retryAfter, "2");
  const savedForPatch = await send(userA, offlinePayload(userA, { holeNumber: "QA-P4" }));
  assert.equal(savedForPatch.status, 201);
  const patchP2024 = await withThrownFindUnique(prisma.drillReport, () =>
    catchPoolError(async () => {
      const { offlineOwnerId: _o, offlineBillingVersion: _b, ...base } = offlinePayload(userA, { holeNumber: "QA-P4", totalMetersDrilled: 12, billableLines: [] });
      return PATCH(new NextRequest("http://localhost/api/drilling-reports/" + savedForPatch.body.reportId, {
        method: "PATCH", headers: { cookie: "gf_session=" + (await token(userA)), "Content-Type": "application/json" }, body: JSON.stringify(base)
      }), { params: Promise.resolve({ reportId: savedForPatch.body.reportId }) });
    })
  );
  console.log(`[20] pre-transaction P2024 on PATCH: status=${patchP2024.status} retryAfter=${patchP2024.retryAfter}`);
  assert.equal(patchP2024.status, 503, "PATCH must map a pre-transaction P2024 to 503, not 500");
  assert.equal(patchP2024.retryAfter, "2");

  // 14. A day plod and a night plod on the same hole and day are two legitimate reports (rigs bill per shift). Null-shift
  // reports from old or offline clients are still accepted, and two of them on the same hole and day are not blocked
  // (the key only covers a set shift; the 26 existing prod rows stay as they are).
  await reset();
  const day = await send(office, { ...online, holeNumber: "QA-SHIFT", shift: "DAY", fromMeter: 0, toMeter: 5, totalMetersDrilled: 5 }, null);
  // The night shift continues the hole; a 400 here would be a continuity problem, a 409 would mean the key wrongly treated day and night as one plod.
  const night = await send(office, { ...online, holeNumber: "QA-SHIFT", shift: "NIGHT", fromMeter: 5, toMeter: 12, totalMetersDrilled: 7 }, null);
  assert.deepEqual([day.status, night.status], [201, 201], night.body?.message ?? "day then night");
  assert.equal(await prisma.drillReport.count({ where: { holeNumber: "QA-SHIFT" } }), 2);
  const noShift = { ...online, holeNumber: "QA-NULL", fromMeter: 0, toMeter: 5, totalMetersDrilled: 5 };
  delete (noShift as { shift?: string }).shift;
  const firstNull = await send(office, noShift, null);
  const secondNull = await send(office, { ...noShift, fromMeter: 5, toMeter: 12, totalMetersDrilled: 7 }, null);
  assert.deepEqual([firstNull.status, secondNull.status], [201, 201], "queued or legacy posts without a shift are not rejected");
  assert.equal(await prisma.drillReport.count({ where: { holeNumber: "QA-NULL", shift: null } }), 2);
  console.log("[14] day + night on the same hole and day both save; null-shift posts from old clients still accepted");

  await reset();
  console.log("Plod duplicate guard passed.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
