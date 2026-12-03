// Sentinel P2 F3: the legacy usage backfill works per company through the scoped client. Two companies with
// legacy-tagged usage requests: each company's rows are cleaned and linked only to its own breakdown reports
// (a tag naming another company's report is dropped, not linked); --company=<code> touches only that company.
// Runs the real script against the local disposable database.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { PrismaClient } from "@prisma/client";

import { assertMcTestDatabaseUrl, seedSyntheticRows } from "./lib/mc-test-db";

const A = "cmp_geofields";
const B = "cmp_mc_b";

function runBackfill(...args: string[]) {
  const r = spawnSync("node", ["--import", "tsx", "scripts/backfill-legacy-usage-linkage.ts", ...args], {
    env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", DATABASE_URL: process.env.DATABASE_URL ?? "" } as unknown as NodeJS.ProcessEnv,
    encoding: "utf8", timeout: 120_000
  });
  return { status: r.status, out: r.stdout + r.stderr };
}

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    assert.equal(await base.user.count(), 0, "start with an empty disposable database");
    await base.company.create({ data: { id: B, name: "MC Test B", code: "mc-test-b", status: "ACTIVE", blobPrefix: `c/${B}/` } });
    const a = await seedSyntheticRows(base, { companyId: A, prefix: "mca", skipTables: ["Role"] });
    const b = await seedSyntheticRows(base, { companyId: B, prefix: "mcb", skipTables: ["Role"] });
    const [aBd] = a.ids.get("BreakdownReport")!;
    const [bBd] = b.ids.get("BreakdownReport")!;
    const [aReq1, aReq2] = a.ids.get("InventoryUsageRequest")!;
    const [bReq1, bReq2] = b.ids.get("InventoryUsageRequest")!;
    const setReason = (id: string, reason: string) =>
      base.inventoryUsageRequest.update({ where: { id }, data: { reason, breakdownReportId: null, maintenanceRequestId: null } });
    await setReason(aReq1, `[usageReasonType:BREAKDOWN] [breakdown:${aBd}] A own`);
    await setReason(bReq1, `[breakdown:${bBd}] B own`);
    await setReason(bReq2, `[usageReasonType:BREAKDOWN] [breakdown:${aBd}] B tag naming A`);
    const row = (id: string) => base.inventoryUsageRequest.findUniqueOrThrow({ where: { id }, select: { companyId: true, reason: true, breakdownReportId: true } });

    // --company limits the run to that company.
    let r = runBackfill("--company=MC-Test-B");
    assert.equal(r.status, 0, r.out);
    assert.match(r.out, /"mc-test-b"/);
    assert.doesNotMatch(r.out, /"geofields"/);
    assert.deepEqual(await row(bReq1), { companyId: B, reason: "B own", breakdownReportId: bBd });
    assert.deepEqual(await row(bReq2), { companyId: B, reason: "B tag naming A", breakdownReportId: null }, "another company's breakdown is not linked");
    assert.equal((await row(aReq1)).reason, `[usageReasonType:BREAKDOWN] [breakdown:${aBd}] A own`, "company A untouched");
    assert.match(r.out, /"droppedBreakdownTags": 1/);

    // Default: every company, each through its own scope.
    await setReason(aReq2, `[breakdown:${bBd}] A tag naming B`);
    r = runBackfill();
    assert.equal(r.status, 0, r.out);
    const report = JSON.parse(r.out.slice(r.out.indexOf("{"))) as { companies: Record<string, { scanned: number; updated: number; droppedBreakdownTags: number }> };
    assert.deepEqual(Object.keys(report.companies).sort(), ["geofields", "mc-test-b"]);
    assert.deepEqual(report.companies.geofields, { scanned: 2, updated: 2, droppedBreakdownTags: 1 });
    assert.deepEqual(report.companies["mc-test-b"], { scanned: 0, updated: 0, droppedBreakdownTags: 0 }, "B already clean");
    assert.deepEqual(await row(aReq1), { companyId: A, reason: "A own", breakdownReportId: aBd });
    assert.deepEqual(await row(aReq2), { companyId: A, reason: "A tag naming B", breakdownReportId: null });

    // Bad or unknown --company: refused, nothing printed as done.
    for (const arg of ["--company=x", "--company=no-such-co"]) {
      const bad = runBackfill(arg);
      assert.equal(bad.status, 1, bad.out);
      assert.doesNotMatch(bad.out, /"ok": true/);
    }
    console.log("legacy backfill scope passed: per company through the scoped client; cross-company breakdown tags dropped; --company limits the run; bad codes refused");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
