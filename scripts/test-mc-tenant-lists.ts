// Scout F3 (phase 2): company A never sees company B's rows in lists or totals. Every table is seeded for A,
// each route's answer is recorded, then every table is seeded for B (rows made "visible": active projects and
// rigs, approved reports and entries) and A's answers must be byte-for-byte the same apart from clock fields,
// with no B id or B marker in them. As a control, B's own lists do show B's rows.
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";

import { signSessionToken } from "../src/lib/auth/session";
import { assertMcTestDatabaseUrl, seedSyntheticRows } from "./lib/mc-test-db";
import { sessionClaimsFor } from "./lib/mc-session";

const A = "cmp_geofields";
const B = "cmp_mc_b";

type Handler = (request: NextRequest, ...rest: never[]) => Promise<Response>;
// [label, route module path, URL, role, isList (B's own view must contain B rows)]
const ROUTES: Array<[string, string, string, "ADMIN" | "OFFICE" | "FIELD", boolean]> = [
  ["inventory items", "../src/app/api/inventory/items/route", "/api/inventory/items", "ADMIN", true],
  ["usage requests", "../src/app/api/inventory/usage-requests/route", "/api/inventory/usage-requests", "OFFICE", true],
  ["inventory overview", "../src/app/api/inventory/overview/route", "/api/inventory/overview", "ADMIN", false],
  ["employees", "../src/app/api/employees/route", "/api/employees", "ADMIN", true],
  ["clients", "../src/app/api/clients/route", "/api/clients", "ADMIN", true],
  ["rigs", "../src/app/api/rigs/route", "/api/rigs", "ADMIN", true],
  ["drilling reports", "../src/app/api/drilling-reports/route", "/api/drilling-reports", "ADMIN", true],
  ["projects", "../src/app/api/projects/route", "/api/projects", "ADMIN", true],
  ["offline drilling projects", "../src/app/api/offline-drilling/route", "/api/offline-drilling", "FIELD", false],
  ["profit summary", "../src/app/api/profit/summary/route", "/api/profit/summary", "ADMIN", false],
  ["dashboard summary", "../src/app/api/dashboard/summary/route", "/api/dashboard/summary", "ADMIN", false],
  ["spending summary", "../src/app/api/spending/summary/route", "/api/spending/summary", "ADMIN", false],
  ["cost tracking summary", "../src/app/api/cost-tracking/summary/route", "/api/cost-tracking/summary", "ADMIN", false],
  ["revenue summary", "../src/app/api/revenue/summary/route", "/api/revenue/summary", "ADMIN", false],
  ["budgets summary", "../src/app/api/budgets/summary/route", "/api/budgets/summary", "ADMIN", false],
  ["approvals summary", "../src/app/api/approvals/summary/route", "/api/approvals/summary", "ADMIN", false],
  ["summary report", "../src/app/api/summary-report/route", "/api/summary-report", "ADMIN", false]
];

// Clock-derived values (generated-at stamps, "today" ranges) differ between the two calls.
const VOLATILE_KEY = /^(generatedAt|asOf|now|serverTime|fetchedAt|timestamp)$/i;
function normalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(normalize);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).filter(([k]) => !VOLATILE_KEY.test(k)).map(([k, v]) => [k, normalize(v)]));
  }
  return value;
}

async function makeVisible(db: PrismaClient, companyId: string) {
  const exec = (sql: string) => db.$executeRawUnsafe(sql, companyId);
  await exec(`UPDATE "Project" SET status = 'ACTIVE', "endDate" = NULL, "closedAt" = NULL, "contractRatePerM" = 100 WHERE "companyId" = $1`);
  await exec(`UPDATE "Rig" SET status = 'ACTIVE' WHERE "companyId" = $1`);
  await exec(`UPDATE "User" SET "isActive" = true WHERE "companyId" = $1`);
  const approvals = await db.$queryRawUnsafe<Array<{ table_name: string }>>(
    `SELECT c.table_name FROM information_schema.columns c
     JOIN information_schema.columns k ON k.table_name = c.table_name AND k.table_schema = 'public' AND k.column_name = 'companyId'
     WHERE c.table_schema = 'public' AND c.column_name = 'approvalStatus' AND c.udt_name = 'EntryApprovalStatus'`);
  for (const { table_name } of approvals) await exec(`UPDATE "${table_name}" SET "approvalStatus" = 'APPROVED' WHERE "companyId" = $1`);
}

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    assert.equal(await base.user.count(), 0, "start with an empty disposable database");
    await base.company.create({ data: { id: B, name: "MC Test B", code: "mc-test-b", status: "ACTIVE", blobPrefix: `c/${B}/` } });
    await seedSyntheticRows(base, { companyId: A, prefix: "mca", skipTables: ["Role"] });
    await makeVisible(base, A);
    const users = async (companyId: string, tag: string) => Object.fromEntries(await Promise.all((["ADMIN", "OFFICE", "FIELD"] as const).map(async (role) =>
      [role, await signSessionToken(sessionClaimsFor(await base.user.create({ data: { companyId, email: `mc-lists-${tag}-${role.toLowerCase()}@example.invalid`, fullName: `Lists ${tag} ${role}`, passwordHash: "synthetic", role } })))]
    ))) as Record<"ADMIN" | "OFFICE" | "FIELD", string>;
    const tokensA = await users(A, "a");

    const call = async ([label, mod, url]: (typeof ROUTES)[number], token: string) => {
      const { GET } = (await import(mod)) as { GET: Handler };
      const res = await GET(new NextRequest("http://localhost" + url, { headers: { cookie: "gf_session=" + token } }), { params: Promise.resolve({}) } as never);
      const text = await res.text();
      assert.equal(res.status, 200, `${label}: ${res.status} ${text.slice(0, 200)}`);
      return text;
    };

    const beforeB = new Map<string, string>();
    for (const route of ROUTES) beforeB.set(route[0], await call(route, tokensA[route[3]]));
    for (const route of ROUTES.filter((r) => r[4])) assert.ok(beforeB.get(route[0])!.includes("mca-"), `${route[0]}: A sees its own rows`);
    // The totals compared below are not all zero (so B's rows would move them if they leaked).
    assert.ok(JSON.parse(beforeB.get("cost tracking summary")!).overview.totalRecognizedSpend > 0);
    assert.ok(JSON.parse(beforeB.get("approvals summary")!).pendingApprovals > 0);
    assert.ok(JSON.parse(beforeB.get("spending summary")!).totals.metersDrilled > 0);
    assert.ok(JSON.parse(beforeB.get("offline drilling projects")!).projects.length > 0);
    if (process.env.MC_LISTS_DEBUG) for (const [k, v] of beforeB) console.log(k, v.slice(0, 400));

    const b = await seedSyntheticRows(base, { companyId: B, prefix: "mcb", skipTables: ["Role"] });
    await makeVisible(base, B);
    const tokensB = await users(B, "b");
    const bIds = [...b.ids.values()].flat().filter((id) => id.length >= 8);
    const bUsers = await base.user.findMany({ where: { companyId: B }, select: { id: true } });
    bIds.push(...bUsers.map((u) => u.id));
    assert.ok(bIds.length > 50, `B has rows in every table (${bIds.length} ids)`);

    for (const route of ROUTES) {
      const [label] = route;
      const after = await call(route, tokensA[route[3]]);
      assert.ok(!after.includes("mcb-"), `${label}: no B marker in A's answer`);
      assert.ok(!after.includes("mc-lists-b-"), `${label}: no B user in A's answer`);
      const leaked = bIds.filter((id) => after.includes(id));
      assert.deepEqual(leaked, [], `${label}: no B id in A's answer`);
      assert.deepEqual(normalize(JSON.parse(after)), normalize(JSON.parse(beforeB.get(label)!)), `${label}: A's answer (incl. totals) unchanged by B's data`);
      // Control: B's own view of the list shows B's rows (so the A check above would have seen a leak).
      const mine = await call(route, tokensB[route[3]]);
      if (route[4]) assert.ok(mine.includes("mcb-") || bIds.some((id) => mine.includes(id)), `${label}: B sees its own rows`);
      assert.ok(!mine.includes("mca-"), `${label}: B never sees A's rows either`);
    }
    console.log(`tenant lists passed: ${ROUTES.length} list/total routes as company A are unchanged by company B's data and show no B row; B sees its own`);
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
