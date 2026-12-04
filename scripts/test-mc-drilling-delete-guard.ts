// Wave 2 drilling fix: deleting a project or rig that still has imported summaries returns 409 (P2003), and the row is untouched.
// SYNTHETIC data only. Local disposable Postgres.
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";

import { DELETE as deleteProject } from "../src/app/api/projects/[projectId]/route";
import { DELETE as deleteRig } from "../src/app/api/rigs/[rigId]/route";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";
import { testSessionToken } from "./lib/mc-session";

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    const fx = memberFixtures(base);
    const admin = await fx.member(COMPANY_A, "drill-del-admin", "ADMIN");
    const client = await base.client.create({ data: { companyId: COMPANY_A, name: "Del Test Co" } });
    const project = await base.project.create({ data: { companyId: COMPANY_A, clientId: client.id, name: "Del Pit", location: "L", startDate: new Date("2020-01-01") } });
    const rig = await base.rig.create({ data: { companyId: COMPANY_A, rigCode: "DEL-RIG-1", model: "m", serialNumber: "del-1" } });
    await base.drillingSummary.create({
      data: {
        companyId: COMPANY_A, projectId: project.id, rigId: rig.id, workDate: new Date("2021-05-01"),
        importBatchId: "t", sourceRef: "t", naturalKey: "del-k", metres: "1", billableAmount: "0", entrySource: "IMPORT"
      } as never
    });
    const req = async (path: string) =>
      new NextRequest("http://localhost" + path, {
        method: "DELETE",
        headers: { cookie: "gf_session=" + (await testSessionToken(admin.id)), "content-type": "application/json" }
      });
    const proj = await deleteProject(await req(`/api/projects/${project.id}`), { params: Promise.resolve({ projectId: project.id }) });
    assert.equal(proj.status, 409, await proj.clone().text());
    assert.match((await proj.json()).message, /drilling summaries/);
    assert.ok(await base.project.findUnique({ where: { id: project.id } }), "the project is still there");
    const rigRes = await deleteRig(await req(`/api/rigs/${rig.id}`), { params: Promise.resolve({ rigId: rig.id }) });
    assert.equal(rigRes.status, 409, await rigRes.clone().text());
    assert.match((await rigRes.json()).message, /drilling summaries/);
    assert.ok(await base.rig.findUnique({ where: { id: rig.id } }), "the rig is still there");
    console.log("drilling delete guard passed: project and rig DELETE return 409 while summaries exist");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
