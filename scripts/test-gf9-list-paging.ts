// GF-9: the plod, expense, breakdown and requisition lists page by "last 90 days + load more".
// Runs only on a disposable local Postgres (127.0.0.1:<port>/geofields_gf5_gf9_*), synthetic data.
// Proves: opt-in (no limit = old behaviour), 90-day default, load more with no duplicates or gaps (even with
// ties on date and createdAt, and a new row arriving mid-walk), widening (window=all, from/to), pending rows
// never hidden by the window, filters still combine, and bad input gets a 400.
import assert from "node:assert/strict";

import { openGf5TestDb } from "./lib/gf5-route-test-harness";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

const DAY = 86_400_000;
const NOW = Date.now();
const ago = (days: number) => new Date(NOW - days * DAY);

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function main() {
  const h = await openGf5TestDb();
  const { prisma, user, request, call, baseFixtures } = h;
  const drilling = await import("../src/app/api/drilling-reports/route");
  const expensesRoute = await import("../src/app/api/expenses/route");
  const inventoryExpenses = await import("../src/app/api/inventory/expenses/route");
  const breakdownsRoute = await import("../src/app/api/breakdowns/route");

  try {
    const admin = await user("ADMIN");
    const { client, rig, project } = await baseFixtures();
    const otherRig = await prisma.rig.create({ data: { rigCode: "GF9-RIG-2", serialNumber: "GF9-RIG-2", model: "QA", status: "ACTIVE" } });

    // 120 rows in groups of 3 that tie on BOTH date and createdAt (the id breaks the tie). Offsets 1,4,7,...,118 days
    // ago: rows 0..89 are inside the 90-day window, rows 90..119 are older. Never on the boundary.
    const offsetOf = (index: number) => Math.floor(index / 3) * 3 + 1;
    const rigOf = (index: number) => (index % 4 === 0 ? otherRig.id : rig.id);
    const statusOf = (index: number) => (index === 5 || index === 100 ? "SUBMITTED" : "APPROVED");

    for (let i = 0; i < 120; i += 1) {
      const when = ago(offsetOf(i));
      await prisma.drillReport.create({
        data: {
          date: when, createdAt: when, clientId: client.id, projectId: project.id, rigId: rigOf(i),
          holeNumber: `H-${i}`, areaLocation: "QA", fromMeter: 0, toMeter: 10, totalMetersDrilled: 10,
          workHours: 8, approvalStatus: statusOf(i), billableAmount: 1000
        }
      });
      const expenseWhen = ago(offsetOf(i));
      await prisma.expense.create({
        data: {
          date: expenseWhen, createdAt: expenseWhen, amount: 10 + i, category: "Fuel", clientId: client.id,
          projectId: project.id, rigId: rigOf(i), approvalStatus: statusOf(i), submittedAt: expenseWhen
        }
      });
    }
    // One very old pending item per list: it must stay visible when the window applies.
    const oldPendingDrill = await prisma.drillReport.create({
      data: {
        date: ago(300), createdAt: ago(300), clientId: client.id, projectId: project.id, rigId: rig.id, holeNumber: "H-OLD",
        areaLocation: "QA", fromMeter: 0, toMeter: 5, totalMetersDrilled: 5, workHours: 4, approvalStatus: "SUBMITTED", billableAmount: 500
      }
    });
    const oldPendingExpense = await prisma.expense.create({
      data: { date: ago(300), createdAt: ago(300), amount: 5, category: "Fuel", clientId: client.id, projectId: project.id, rigId: rig.id, approvalStatus: "SUBMITTED" }
    });

    // Breakdowns: 60 in groups of 3 tied on createdAt; i < 45 recent (offsets 1..43), the rest older.
    const breakdownStatus = (i: number) => (i % 5 === 0 ? "RESOLVED" : i % 5 === 1 ? "completed" : "OPEN");
    for (let i = 0; i < 60; i += 1) {
      const when = ago(Math.floor(i / 3) * 6 + 1); // 1,7,...,115
      await prisma.breakdownReport.create({
        data: {
          reportDate: when, createdAt: when, reportedById: admin.id, rigId: rigOf(i), projectId: project.id, clientId: client.id,
          title: `B-${i}`, description: "synthetic", status: breakdownStatus(i)
        }
      });
    }
    const oldOpenBreakdown = await prisma.breakdownReport.create({
      data: { reportDate: ago(250), createdAt: ago(250), reportedById: admin.id, rigId: rig.id, projectId: project.id, clientId: client.id, title: "B-OLD-OPEN", description: "synthetic", status: "OPEN" }
    });

    const windowStart = new Date(Date.UTC(new Date(NOW).getUTCFullYear(), new Date(NOW).getUTCMonth(), new Date(NOW).getUTCDate()) - 90 * DAY);
    const sorted = <T extends { id: string; createdAt: Date }>(rows: T[], key: (row: T) => Date) =>
      [...rows].sort((a, b) => key(b).getTime() - key(a).getTime() || b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1));

    const paging = (json: Json) => (json.paging ?? json.meta?.paging) as Json | undefined;

    // Walk every page of a list; assert size, no repeats, and return the ids in order.
    async function walk(path: string, handler: (req: never) => Promise<Response>, actor: typeof admin, limit: number, label: string) {
      const ids: string[] = [];
      let cursor: string | null = null;
      for (let page = 0; page < 40; page += 1) {
        const sep = path.includes("?") ? "&" : "?";
        const url = `${path}${sep}limit=${limit}${cursor ? `&cursor=${cursor}` : ""}`;
        const json = await call(handler(await request(url, actor) as never), 200, `${label} page ${page}`);
        const meta = paging(json);
        assert.ok(meta, `${label}: paged response carries paging meta`);
        assert.equal(meta.limit, limit, `${label}: limit echoed`);
        assert.ok(json.data.length <= limit, `${label}: page ${page} within limit`);
        ids.push(...json.data.map((row: { id: string }) => row.id));
        if (!meta.nextCursor) {
          assert.equal(meta.hasMore, false);
          return ids;
        }
        assert.equal(json.data.length, limit, `${label}: a page with a next cursor is full`);
        assert.equal(meta.hasMore, true);
        cursor = meta.nextCursor;
      }
      throw new Error(`${label}: did not finish paging`);
    }
    const noRepeats = (ids: string[], label: string) => assert.equal(new Set(ids).size, ids.length, `${label}: no duplicate rows`);

    // ---------------- plods (drilling reports) ----------------
    const allDrill = await prisma.drillReport.findMany();
    const drillIn = (row: (typeof allDrill)[number]) => row.date >= windowStart;
    const drillPending = (row: (typeof allDrill)[number]) => row.approvalStatus === "SUBMITTED";
    const byDate = (row: (typeof allDrill)[number]) => row.date;

    const legacyDrill = await call(drilling.GET(await request("/api/drilling-reports", admin) as never), 200, "drilling legacy");
    assert.equal(legacyDrill.data.length, allDrill.length, "unpaged request still returns every plod");
    assert.equal(paging(legacyDrill), undefined, "unpaged request has no paging meta");
    assert.equal(legacyDrill.stats.reportsLogged, allDrill.length);

    const drillDefault = await walk("/api/drilling-reports", drilling.GET as never, admin, 17, "drilling default");
    noRepeats(drillDefault, "drilling default");
    assert.deepEqual(
      drillDefault,
      sorted(allDrill.filter((row) => drillIn(row) || drillPending(row)), byDate).map((row) => row.id),
      "default = last 90 days plus pending rows, in a stable order, with no gaps"
    );
    assert.ok(drillDefault.includes(oldPendingDrill.id), "old pending plod is not hidden by the window");
    const olderThanWindow = drillDefault.filter((id) => allDrill.find((row) => row.id === id && !drillIn(row)));
    assert.deepEqual(olderThanWindow.sort(), allDrill.filter((row) => !drillIn(row) && drillPending(row)).map((row) => row.id).sort());

    const firstDrillPage = await call(drilling.GET(await request("/api/drilling-reports?limit=25", admin) as never), 200, "drilling first");
    assert.equal(paging(firstDrillPage)?.windowDays, 90);
    assert.equal(firstDrillPage.stats.reportsLogged, drillDefault.length, "stats describe the whole window, not one page");
    assert.equal(firstDrillPage.counts.total, drillDefault.length, "counts.total is a server count of the filtered set, not the loaded page");
    assert.ok(firstDrillPage.data.length < firstDrillPage.counts.total, "first page is shorter than the server total");

    const drillAll = await walk("/api/drilling-reports?window=all", drilling.GET as never, admin, 40, "drilling all");
    noRepeats(drillAll, "drilling all");
    assert.deepEqual(drillAll, sorted(allDrill, byDate).map((row) => row.id), "window=all widens to every row");

    const rangeFrom = ago(130).toISOString().slice(0, 10);
    const rangeTo = ago(100).toISOString().slice(0, 10);
    const drillRange = await walk(`/api/drilling-reports?from=${rangeFrom}&to=${rangeTo}`, drilling.GET as never, admin, 7, "drilling range");
    const rangeExpected = allDrill.filter((row) => row.date >= new Date(rangeFrom) && row.date <= new Date(`${rangeTo}T23:59:59.999Z`));
    assert.ok(rangeExpected.length > 0 && rangeExpected.every((row) => !drillIn(row)));
    assert.deepEqual(drillRange, sorted(rangeExpected, byDate).map((row) => row.id), "an explicit date range wins over the 90-day window");

    const drillRig = await walk(`/api/drilling-reports?rigId=${otherRig.id}`, drilling.GET as never, admin, 9, "drilling rig filter");
    assert.deepEqual(
      drillRig,
      sorted(allDrill.filter((row) => row.rigId === otherRig.id && (drillIn(row) || drillPending(row))), byDate).map((row) => row.id),
      "filters combine with the window (pending rows stay)"
    );
    const drillPendingOnly = await walk("/api/drilling-reports?approvalStatus=SUBMITTED", drilling.GET as never, admin, 1, "drilling pending");
    assert.deepEqual(drillPendingOnly, sorted(allDrill.filter(drillPending), byDate).map((row) => row.id), "the pending queue ignores the window");

    // A new report arrives while someone is on page 1: the rest of the walk neither repeats nor skips a row.
    const page1 = await call(drilling.GET(await request("/api/drilling-reports?limit=20", admin) as never), 200, "drilling mid-walk 1");
    const arrival = await prisma.drillReport.create({
      data: { date: ago(0), createdAt: ago(0), clientId: client.id, projectId: project.id, rigId: rig.id, holeNumber: "H-NEW", areaLocation: "QA", fromMeter: 0, toMeter: 1, totalMetersDrilled: 1, workHours: 1, approvalStatus: "APPROVED" }
    });
    const rest: string[] = [];
    let next: string | null = paging(page1)?.nextCursor ?? null;
    while (next) {
      const json = await call(drilling.GET(await request(`/api/drilling-reports?limit=20&cursor=${next}`, admin) as never), 200, "drilling mid-walk n");
      rest.push(...json.data.map((row: { id: string }) => row.id));
      next = paging(json)?.nextCursor ?? null;
    }
    const merged = [...page1.data.map((row: { id: string }) => row.id), ...rest];
    noRepeats(merged, "drilling mid-walk");
    assert.ok(!merged.includes(arrival.id), "the new row is not mixed into an older walk");
    assert.deepEqual(merged, drillDefault, "no gaps and no repeats while new rows arrive");
    await prisma.drillReport.delete({ where: { id: arrival.id } });

    for (const bad of ["limit=0", "limit=abc", "limit=5&cursor=bad%20cursor"]) {
      await call(drilling.GET(await request(`/api/drilling-reports?${bad}`, admin) as never), 400, `drilling ${bad}`);
    }

    // ---------------- expenses ----------------
    const allExpenses = await prisma.expense.findMany();
    const expIn = (row: (typeof allExpenses)[number]) => row.date >= windowStart;
    const expPending = (row: (typeof allExpenses)[number]) => row.approvalStatus === "SUBMITTED";
    const expDate = (row: (typeof allExpenses)[number]) => row.date;

    for (const [label, path, handler] of [
      ["expenses", "/api/expenses", expensesRoute.GET],
      ["inventory expenses", "/api/inventory/expenses", inventoryExpenses.GET]
    ] as const) {
      const legacy = await call((handler as never as (r: never) => Promise<Response>)(await request(path, admin) as never), 200, `${label} legacy`);
      assert.equal(legacy.data.length, allExpenses.length, `${label}: unpaged request still returns every expense`);
      assert.equal(paging(legacy), undefined, `${label}: no paging meta when unpaged`);

      const typed = handler as never as (req: never) => Promise<Response>;
      const ids = await walk(path, typed, admin, 19, `${label} default`);
      noRepeats(ids, `${label} default`);
      assert.deepEqual(
        ids,
        sorted(allExpenses.filter((row) => expIn(row) || expPending(row)), expDate).map((row) => row.id),
        `${label}: default window plus pending rows, stable order, no gaps`
      );
      const all = await walk(`${path}?window=all`, typed, admin, 50, `${label} all`);
      assert.deepEqual(all, sorted(allExpenses, expDate).map((row) => row.id), `${label}: window=all widens`);
    }
    const pendingExpenseIds = await walk("/api/expenses?status=SUBMITTED", expensesRoute.GET as never, admin, 2, "expenses pending");
    assert.deepEqual(pendingExpenseIds, sorted(allExpenses.filter(expPending), expDate).map((row) => row.id), "pending expenses ignore the window");
    assert.ok(pendingExpenseIds.includes(oldPendingExpense.id));
    const pendingFirst = await call(expensesRoute.GET(await request("/api/expenses?status=SUBMITTED&limit=5", admin) as never), 200, "expenses pending meta");
    assert.equal(paging(pendingFirst)?.windowDays, null, "a pending-only queue does not advertise a 90-day window");
    const expRig = await walk(`/api/expenses?rigId=${otherRig.id}`, expensesRoute.GET as never, admin, 6, "expenses rig");
    assert.deepEqual(expRig, sorted(allExpenses.filter((row) => row.rigId === otherRig.id && (expIn(row) || expPending(row))), expDate).map((row) => row.id));
    const expFirst = await call(expensesRoute.GET(await request("/api/expenses?limit=5", admin) as never), 200, "expenses first page");
    const expStatusTotal = Object.values(expFirst.meta.statusCounts as Record<string, number>).reduce((sum, n) => sum + n, 0);
    assert.ok(expStatusTotal > 5, "status counts describe the whole window, not just the page");
    assert.equal(expFirst.meta.counts.totalCount, expStatusTotal, "expense counts.totalCount matches the filtered set, not the page");
    assert.ok(expFirst.data.length < expFirst.meta.counts.totalCount);
    const invFirst = await call(inventoryExpenses.GET(await request("/api/inventory/expenses?limit=5", admin) as never), 200, "inventory first page");
    const invCounts = invFirst.meta.counts as Record<string, number>;
    assert.equal(invCounts.total, sorted(allExpenses.filter((row) => expIn(row) || expPending(row)), expDate).length);
    assert.ok(invFirst.data.length < invCounts.total);
    assert.equal(invCounts.UNLINKED + invCounts.PENDING_APPROVAL + invCounts.NEEDS_RECOGNITION + invCounts.COST_RECOGNIZED, invCounts.total);

    // ---------------- breakdowns ----------------
    const allBreakdowns = await prisma.breakdownReport.findMany();
    const bdIn = (row: (typeof allBreakdowns)[number]) => row.createdAt >= windowStart;
    const bdResolved = (row: (typeof allBreakdowns)[number]) => ["RESOLVED", "COMPLETED", "CLOSED"].includes(row.status.trim().toUpperCase());
    const bdKey = (row: (typeof allBreakdowns)[number]) => row.createdAt;

    const legacyBd = await call(breakdownsRoute.GET(await request("/api/breakdowns", admin) as never), 200, "breakdowns legacy");
    assert.equal(legacyBd.data.length, allBreakdowns.length);
    assert.equal(paging(legacyBd), undefined);

    const bdDefault = await walk("/api/breakdowns", breakdownsRoute.GET as never, admin, 11, "breakdowns default");
    noRepeats(bdDefault, "breakdowns default");
    assert.deepEqual(
      bdDefault,
      sorted(allBreakdowns.filter((row) => bdIn(row) || !bdResolved(row)), bdKey).map((row) => row.id),
      "recent breakdowns plus every OPEN one"
    );
    assert.ok(bdDefault.includes(oldOpenBreakdown.id), "an old OPEN breakdown is not hidden by the window");
    const bdAll = await walk("/api/breakdowns?window=all", breakdownsRoute.GET as never, admin, 25, "breakdowns all");
    assert.deepEqual(bdAll, sorted(allBreakdowns, bdKey).map((row) => row.id));
    const bdOpen = await walk("/api/breakdowns?status=OPEN", breakdownsRoute.GET as never, admin, 4, "breakdowns open");
    assert.deepEqual(bdOpen, sorted(allBreakdowns.filter((row) => !bdResolved(row)), bdKey).map((row) => row.id), "status=OPEN ignores the window");
    const bdResolvedIds = await walk("/api/breakdowns?status=RESOLVED", breakdownsRoute.GET as never, admin, 5, "breakdowns resolved");
    assert.deepEqual(bdResolvedIds, sorted(allBreakdowns.filter((row) => bdResolved(row) && bdIn(row)), bdKey).map((row) => row.id), "resolved history is windowed");
    const bdRig = await walk(`/api/breakdowns?rigId=${otherRig.id}`, breakdownsRoute.GET as never, admin, 3, "breakdowns rig");
    assert.deepEqual(bdRig, sorted(allBreakdowns.filter((row) => row.rigId === otherRig.id && (bdIn(row) || !bdResolved(row))), bdKey).map((row) => row.id));
    await call(breakdownsRoute.GET(await request("/api/breakdowns?limit=0", admin) as never), 400, "breakdowns bad limit");
    const bdFirst = await call(breakdownsRoute.GET(await request("/api/breakdowns?limit=8", admin) as never), 200, "breakdowns first page counts");
    const openExpected = allBreakdowns.filter((row) => !bdResolved(row)).length;
    assert.equal(bdFirst.counts.open, openExpected, "breakdown open count is a server count, not the loaded page");
    assert.equal(bdFirst.counts.total, bdDefault.length);
    assert.ok(bdFirst.data.length < bdFirst.counts.total);
    assert.ok(bdFirst.data.filter((row: { status: string }) => !bdResolved({ status: row.status } as never)).length <= bdFirst.counts.open);

    // ---------------- requisitions (approvals / purchase requests; JSON payload rows, paged in memory) ----------------
    const reqIds = { all: [] as string[], windowed: [] as string[], pending: [] as string[], oldPending: "" };
    const reqStatus = (i: number) => (i === 33 ? "SUBMITTED" : i === 34 ? "APPROVED" : i % 7 === 0 ? "REJECTED" : "PURCHASE_COMPLETED");
    for (let i = 0; i < 45; i += 1) {
      const offset = Math.floor(i / 3) * 8 + 1; // 1,9,...,113: groups of 3 share one submittedAt
      const submittedAt = ago(offset);
      const status = reqStatus(i);
      const row = await prisma.summaryReport.create({
        data: {
          reportDate: submittedAt, createdAt: submittedAt, reportType: "PURCHASE_REQUISITION", clientId: client.id, projectId: project.id,
          payloadJson: JSON.stringify({
            type: "LIVE_PROJECT_PURCHASE", status, requisitionCode: `REQ-GF9-${i}`, submittedAt: submittedAt.toISOString(),
            context: { clientId: client.id, projectId: project.id, rigId: rig.id }
          })
        }
      });
      reqIds.all.push(row.id);
      const terminal = status === "PURCHASE_COMPLETED" || status === "REJECTED";
      if (!terminal || submittedAt >= windowStart) reqIds.windowed.push(row.id);
      if (!terminal) reqIds.pending.push(row.id);
      if (i === 33) reqIds.oldPending = row.id;
    }
    const rowsById = new Map((await prisma.summaryReport.findMany()).map((row) => [row.id, row]));
    const reqTime = (id: string) => new Date(JSON.parse(rowsById.get(id)!.payloadJson).submittedAt).getTime();
    const reqOrder = (ids: string[]) => [...ids].sort((a, b) => reqTime(b) - reqTime(a) || (a < b ? 1 : -1));
    const requisitions = await import("../src/app/api/requisitions/route");

    const legacyReq = await call(requisitions.GET(await request("/api/requisitions", admin) as never), 200, "requisitions legacy");
    assert.equal(legacyReq.data.length, reqIds.all.length, "unpaged request still returns every requisition");
    assert.equal(paging(legacyReq), undefined);
    assert.equal(legacyReq.meta.count, reqIds.all.length);

    const reqDefault = await walk("/api/requisitions", requisitions.GET as never, admin, 8, "requisitions default");
    noRepeats(reqDefault, "requisitions default");
    assert.deepEqual(reqDefault, reqOrder(reqIds.windowed), "last 90 days plus every still-pending requisition, stable order, no gaps");
    assert.ok(reqDefault.includes(reqIds.oldPending), "an old pending requisition is not hidden by the window");
    const reqAll = await walk("/api/requisitions?window=all", requisitions.GET as never, admin, 12, "requisitions all");
    assert.deepEqual(reqAll, reqOrder(reqIds.all), "window=all widens");
    const reqPending = await walk("/api/requisitions?status=SUBMITTED", requisitions.GET as never, admin, 1, "requisitions pending");
    assert.deepEqual(reqPending, [reqIds.oldPending], "the pending queue ignores the window");
    const reqRange = await walk(`/api/requisitions?from=${ago(120).toISOString().slice(0, 10)}&to=${ago(100).toISOString().slice(0, 10)}`, requisitions.GET as never, admin, 3, "requisitions range");
    assert.ok(reqRange.length > 0, "an explicit range reaches past the window");
    for (const id of reqRange) assert.ok(reqTime(id) < windowStart.getTime());
    const reqFirst = await call(requisitions.GET(await request("/api/requisitions?limit=5", admin) as never), 200, "requisitions first page counts");
    assert.equal(reqFirst.meta.counts.total, reqIds.windowed.length, "requisition counts.total is the filtered set, not the page");
    assert.ok(reqFirst.data.length < reqFirst.meta.counts.total);
    const reqExcluded = await call(requisitions.GET(await request("/api/requisitions?limit=5&excludeType=LIVE_PROJECT_PURCHASE", admin) as never), 200, "requisitions excludeType");
    assert.equal(reqExcluded.meta.counts.total, 0);
    await call(requisitions.GET(await request("/api/requisitions?limit=3&cursor=nope123", admin) as never), 400, "requisitions unknown cursor");
    await call(requisitions.GET(await request("/api/requisitions?limit=-1", admin) as never), 400, "requisitions bad limit");

    const pendingMeta = await call(drilling.GET(await request("/api/drilling-reports?approvalStatus=SUBMITTED&limit=5", admin) as never), 200, "drilling pending meta");
    assert.equal(paging(pendingMeta)?.windowDays, null, "submitted plods do not advertise a 90-day window");
    const pendingAsc = await walk("/api/drilling-reports?approvalStatus=SUBMITTED&order=asc", drilling.GET as never, admin, 1, "drilling pending asc");
    const pendingAscIds = [...sorted(allDrill.filter(drillPending), byDate).map((row) => row.id)].reverse();
    assert.deepEqual(pendingAsc, pendingAscIds, "order=asc pages oldest first with no gaps");

    // Stale cursor: the last row of page 1 leaves the filter, or is deleted. The next page must start at the old next row.
    const cursorPage1 = await call(drilling.GET(await request("/api/drilling-reports?approvalStatus=SUBMITTED&order=asc&limit=1", admin) as never), 200, "cursor stability page 1");
    const cursorToken = paging(cursorPage1)?.nextCursor as string;
    assert.ok(cursorToken);
    assert.equal(cursorPage1.data[0].id, pendingAscIds[0]);
    await prisma.drillReport.update({ where: { id: pendingAscIds[0] }, data: { approvalStatus: "APPROVED" } });
    const afterApprove = await call(drilling.GET(await request(`/api/drilling-reports?approvalStatus=SUBMITTED&order=asc&limit=1&cursor=${cursorToken}`, admin) as never), 200, "cursor after approve");
    assert.equal(afterApprove.data[0]?.id, pendingAscIds[1], "approving the cursor row does not skip the next pending row");
    assert.equal(afterApprove.counts.total, pendingAscIds.length - 1);
    await prisma.drillReport.delete({ where: { id: pendingAscIds[0] } });
    const afterDelete = await call(drilling.GET(await request(`/api/drilling-reports?approvalStatus=SUBMITTED&order=asc&limit=1&cursor=${cursorToken}`, admin) as never), 200, "cursor after delete");
    assert.equal(afterDelete.data[0]?.id, pendingAscIds[1], "deleting the cursor row does not end the list or skip the next row");

    const spending = await import("../src/app/api/spending/drilling-reports/route");
    const spendingLegacy = await call(spending.GET(await request(`/api/spending/drilling-reports?projectId=${project.id}`, admin) as never), 200, "spending plods legacy");
    const approvedPlods = allDrill.filter((row) => row.projectId === project.id && row.approvalStatus === "APPROVED");
    assert.equal(spendingLegacy.rows.length, approvedPlods.length, "unpaged spending plods still return every approved report");
    assert.equal(paging(spendingLegacy), undefined);
    const spendingIds: string[] = [];
    let spendingCursor: string | null = null;
    for (let page = 0; page < 40; page += 1) {
      const url = `/api/spending/drilling-reports?projectId=${project.id}&limit=17${spendingCursor ? `&cursor=${spendingCursor}` : ""}`;
      const json = await call(spending.GET(await request(url, admin) as never), 200, `spending plods page ${page}`);
      const meta = paging(json);
      assert.ok(meta, "spending plods paged response carries paging meta");
      spendingIds.push(...json.rows.map((row: { id: string }) => row.id));
      if (!meta.nextCursor) break;
      spendingCursor = meta.nextCursor;
    }
    noRepeats(spendingIds, "spending plods default");
    assert.deepEqual(spendingIds, sorted(approvedPlods.filter(drillIn), byDate).map((row) => row.id), "spending plods default to the last 90 days, stable order, no gaps");
    const spendingFirst = await call(spending.GET(await request(`/api/spending/drilling-reports?projectId=${project.id}&limit=10`, admin) as never), 200, "spending window meta");
    assert.equal(paging(spendingFirst)?.windowDays, 90);
    assert.equal(spendingFirst.counts.total, spendingIds.length, "spending counts.total is the filtered set, not the page");
    assert.ok(spendingFirst.rows.length < spendingFirst.counts.total);

    // Age buckets on the Approvals queues must be server counts of the full filtered set, not the loaded page.
    const ageAt = (hours: number) => new Date(NOW - hours * 3_600_000);
    for (const [hours, n] of [[6, 12], [36, 12], [96, 18]] as const) {
      for (let i = 0; i < n; i += 1) {
        const when = ageAt(hours);
        await prisma.drillReport.create({
          data: {
            date: when, createdAt: when, submittedAt: when, clientId: client.id, projectId: project.id, rigId: rig.id,
            holeNumber: `H-AGE-${hours}-${i}`, areaLocation: "QA", fromMeter: 0, toMeter: 1, totalMetersDrilled: 1,
            workHours: 1, approvalStatus: "SUBMITTED", billableAmount: 1
          }
        });
        await prisma.summaryReport.create({
          data: {
            reportDate: when, createdAt: when, reportType: "PURCHASE_REQUISITION", clientId: client.id, projectId: project.id,
            payloadJson: JSON.stringify({
              type: "LIVE_PROJECT_PURCHASE", status: "SUBMITTED", requisitionCode: `REQ-AGE-${hours}-${i}`,
              submittedAt: when.toISOString(), context: { clientId: client.id, projectId: project.id, rigId: rig.id }
            })
          }
        });
      }
    }
    const leftoverDrillPending = await prisma.drillReport.count({ where: { approvalStatus: "SUBMITTED" } });
    const drillAge = await call(drilling.GET(await request("/api/drilling-reports?approvalStatus=SUBMITTED&limit=5", admin) as never), 200, "drilling age buckets");
    assert.equal(drillAge.data.length, 5);
    assert.equal(drillAge.counts.total, leftoverDrillPending);
    assert.equal(drillAge.counts.under24, 12);
    assert.equal(drillAge.counts.over24, 12);
    assert.equal(drillAge.counts.over3d, leftoverDrillPending - 24);
    assert.ok(drillAge.counts.over24 > drillAge.data.length && drillAge.counts.over3d > drillAge.data.length, "drilling age buckets are larger than the loaded page");
    assert.equal(drillAge.counts.under24 + drillAge.counts.over24 + drillAge.counts.over3d, drillAge.counts.total);

    const leftoverReqPending = (await prisma.summaryReport.findMany({ where: { reportType: "PURCHASE_REQUISITION" } }))
      .filter((row) => JSON.parse(row.payloadJson).status === "SUBMITTED").length;
    const reqAge = await call(requisitions.GET(await request("/api/requisitions?status=SUBMITTED&limit=5", admin) as never), 200, "requisition age buckets");
    assert.equal(reqAge.data.length, 5);
    assert.equal(reqAge.meta.counts.total, leftoverReqPending);
    assert.equal(reqAge.meta.counts.under24, 12);
    assert.equal(reqAge.meta.counts.over24, 12);
    assert.equal(reqAge.meta.counts.over3d, leftoverReqPending - 24);
    assert.ok(reqAge.meta.counts.over24 > reqAge.data.length && reqAge.meta.counts.over3d > reqAge.data.length, "requisition age buckets are larger than the loaded page");
    assert.equal(reqAge.meta.counts.under24 + reqAge.meta.counts.over24 + reqAge.meta.counts.over3d, reqAge.meta.counts.total);

    console.log("GF-9 list paging checks passed (plods, expenses, inventory expenses, breakdowns, requisitions, spending plods).");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => {
  console.error(error);
  process.exit(1);
});
