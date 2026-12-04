// Wave 2: the read-only drilling summaries screen and its API. SYNTHETIC data only; local disposable Postgres.
// Proves: role check ("drilling:view", like the drilling reports list), tenant scoping (company B's rows and projects never appear, even by id),
// keyset pagination with no repeats or gaps (ties on date and createdAt), project and date filters (inclusive), 400s for bad input, no money
// field in the response, GET only (no write handler), and a page with no edit controls behind the same permission.
import assert from "node:assert/strict";
import fs from "node:fs";
import { PrismaClient, type UserRole } from "@prisma/client";

import * as route from "../src/app/api/drilling-summaries/route";
import { canAccess } from "../src/lib/auth/permissions";
import { getPermissionForPath } from "../src/lib/auth/route-permissions";
import { navItems } from "../src/lib/navigation";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const B = "cmp_dsum_b";
type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    const fx = memberFixtures(base);
    await fx.company(B, "Dsum B");
    const admin = await fx.member(COMPANY_A, "dsum-admin", "ADMIN");
    const roles: UserRole[] = ["ADMIN", "MANAGER", "STAFF", "OFFICE", "MECHANIC", "FIELD"];
    const viewer = roles.find((r) => r !== "ADMIN" && canAccess(r, "drilling:view"))!;
    const blocked = roles.find((r) => !canAccess(r, "drilling:view"));
    const viewerUser = await fx.member(COMPANY_A, "dsum-viewer", viewer);
    const blockedUser = blocked ? await fx.member(COMPANY_A, "dsum-blocked", blocked) : null;
    const adminB = await fx.member(B, "dsum-admin-b", "ADMIN");

    const client = await base.client.create({ data: { companyId: COMPANY_A, name: "Dsum Test Co" } });
    const p1 = await base.project.create({ data: { companyId: COMPANY_A, clientId: client.id, name: "Dsum Pit One", location: "L", startDate: new Date("2020-01-01") } });
    const p2 = await base.project.create({ data: { companyId: COMPANY_A, clientId: client.id, name: "Dsum Pit Two", location: "L", startDate: new Date("2020-01-01") } });
    await base.project.create({ data: { companyId: COMPANY_A, clientId: client.id, name: "Dsum Empty Pit", location: "L", startDate: new Date("2020-01-01") } });
    const rig = await base.rig.create({ data: { companyId: COMPANY_A, rigCode: "DSUM-RIG-1", model: "m", serialNumber: "dsum-1" } });
    const clientB = await base.client.create({ data: { companyId: B, name: "Dsum B Co" } });
    const pB = await base.project.create({ data: { companyId: B, clientId: clientB.id, name: "Dsum B Pit", location: "L", startDate: new Date("2020-01-01") } });

    // 120 rows in A over 40 days, three per day that tie on workDate AND createdAt (the id breaks the tie); 5 rows in B.
    const createdAt = new Date("2026-01-01T00:00:00Z");
    const data = Array.from({ length: 120 }, (_, i) => ({
      companyId: COMPANY_A, projectId: i % 2 ? p2.id : p1.id, rigId: i % 3 ? rig.id : null, workDate: new Date(Date.UTC(2021, 0, 1 + Math.floor(i / 3))),
      holeNumber: `DS-${i}`, metres: "10", workHours: "5", billableAmount: "0", entrySource: "IMPORT", importBatchId: "t", sourceRef: "t", naturalKey: `dsum-${i}`, createdAt
    }));
    await base.drillingSummary.createMany({ data: data as never });
    await base.drillingSummary.createMany({ data: Array.from({ length: 5 }, (_, i) => ({ companyId: B, projectId: pB.id, workDate: new Date("2021-01-05"), holeNumber: `B-${i}`, importBatchId: "t", sourceRef: "t", naturalKey: `dsum-b-${i}`, billableAmount: "0", entrySource: "IMPORT" })) as never });
    const bIds = new Set((await base.drillingSummary.findMany({ where: { companyId: B }, select: { id: true } })).map((r) => r.id));

    const get = async (userId: string, query = "") => {
      const res = await route.GET(fx.req(`/api/drilling-summaries${query ? `?${query}` : ""}`, await fx.token(userId)));
      return { status: res.status, body: (await res.json()) as Json };
    };

    // ---- role check ----
    assert.equal((await route.GET(fx.req("/api/drilling-summaries", null))).status, 401, "signed out");
    if (blockedUser) assert.equal((await get(blockedUser.id)).status, 403, `${blocked} has no drilling:view`);
    assert.equal((await get(viewerUser.id)).status, 200, `${viewer} has drilling:view`);
    assert.equal(getPermissionForPath("/drilling-summaries"), "drilling:view", "the page uses the same permission");
    assert.equal(navItems.find((item) => item.href === "/drilling-summaries")?.permission, "drilling:view");

    // ---- default: first page of 50, newest first, A only, no money ----
    const first = await get(admin.id);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.deepEqual([first.body.data.length, first.body.total, first.body.paging.hasMore, first.body.paging.limit], [50, 120, true, 50]);
    assert.equal(first.body.data[0].workDate, "2021-02-09");
    assert.ok(first.body.data.every((r: Json) => !bIds.has(r.id)), "no company B row");
    // dec4 §1 cost toggle: Admin (default ON) gets the billable amount; a role whose costs are OFF does not, nor does a hidden Admin.
    assert.equal(first.body.costsVisible, true);
    assert.ok(first.body.data.every((r: Json) => r.billableAmount === "0.00" && "billableBasis" in r), "Admin: billable amount shown");
    const fieldUser = await fx.member(COMPANY_A, "dsum-field", "FIELD");
    const fieldView = await get(fieldUser.id);
    assert.equal(fieldView.status, 200);
    assert.ok(fieldView.body.costsVisible === false && fieldView.body.data.every((r: Json) => !("billableAmount" in r) && !("billableBasis" in r)), "Field (default OFF): no money field");
    await base.costVisibilitySetting.create({ data: { companyId: COMPANY_A, role: "ADMIN", visible: false } });
    const hiddenAdmin = await get(admin.id);
    assert.ok(hiddenAdmin.body.costsVisible === false && hiddenAdmin.body.data.every((r: Json) => !("billableAmount" in r)), "Admin hidden: no money field");
    await base.costVisibilitySetting.deleteMany({ where: { companyId: COMPANY_A } });
    assert.deepEqual(first.body.data[0].metres, "10.00");
    assert.deepEqual(first.body.filterOptions.projects.map((p: Json) => p.name), ["Dsum Pit One", "Dsum Pit Two"], "only A's projects that have summaries");

    // ---- walk every page: no repeat, no gap, total order ----
    const seen: string[] = [];
    let cursor: string | null = null;
    let guard = 0;
    do {
      const r = await get(admin.id, `limit=17${cursor ? `&cursor=${cursor}` : ""}`);
      assert.equal(r.status, 200);
      seen.push(...r.body.data.map((x: Json) => x.id));
      cursor = r.body.paging.nextCursor;
    } while (cursor && ++guard < 20);
    assert.equal(seen.length, 120);
    assert.equal(new Set(seen).size, 120, "no repeats");
    const oldest = await get(admin.id, "order=asc&limit=200");
    assert.deepEqual(oldest.body.data.map((x: Json) => x.id), [...seen].reverse(), "asc is the exact reverse of the desc walk");
    assert.equal((await get(admin.id, "limit=500")).body.paging.limit, 200, "limit is capped at 200");

    // ---- filters ----
    const byProject = await get(admin.id, `projectId=${p2.id}&limit=200`);
    assert.deepEqual([byProject.body.total, byProject.body.data.every((r: Json) => r.project.id === p2.id)], [60, true]);
    const range = await get(admin.id, "from=2021-01-02&to=2021-01-03&limit=200");
    assert.deepEqual([range.body.total, [...new Set(range.body.data.map((r: Json) => r.workDate))].sort()], [6, ["2021-01-02", "2021-01-03"]], "from and to are inclusive");
    const both = await get(admin.id, `projectId=${p1.id}&from=2021-01-02&to=2021-01-03`);
    assert.equal(both.body.total, 3);
    assert.equal((await get(admin.id, `projectId=${pB.id}`)).body.total, 0, "another company's project id shows nothing");
    const asB = await get(adminB.id, "limit=200");
    assert.deepEqual([asB.body.total, asB.body.data.every((r: Json) => bIds.has(r.id))], [5, true], "company B sees only its own rows");

    // ---- bad input ----
    for (const q of ["from=2021-02-30", "to=yesterday", "from=2021-01-05&to=2021-01-01", "cursor=!!!", "limit=0", "projectId=" + "x".repeat(80)]) {
      assert.equal((await get(admin.id, q)).status, 400, q);
    }

    // ---- read only: GET is the only handler; the page has no edit controls ----
    assert.deepEqual(Object.keys(route).filter((k) => /^(GET|POST|PUT|PATCH|DELETE)$/.test(k)), ["GET"]);
    const page = fs.readFileSync("src/app/drilling-summaries/page.tsx", "utf8");
    assert.match(page, /permission="drilling:view"/);
    assert.ok(!/method:\s*"(POST|PUT|PATCH|DELETE)"/i.test(page), "the page sends no write request");
    assert.ok(!/>\s*(Edit|Delete|Save|Add|Remove|Import)\b/.test(page), "no edit, delete, save, add or import control");
    assert.ok(!/<input(?![^>]*type="date")/.test(page), "the only inputs are the two date filters");
    console.log(`drilling summaries screen passed: drilling:view (${viewer} 200${blocked ? `, ${blocked} 403` : ""}, signed out 401); tenant scoped; keyset pages without repeats or gaps; project and inclusive date filters; 400s; no money field; GET only; no edit controls`);
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
