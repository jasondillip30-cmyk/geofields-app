// Scout F4: company A deciding company B's usage request or batch is a 404 and changes nothing (it was a 500
// when the composite FK refused the write). The scoped client already hides B's rows; the routes also map a
// composite-FK / not-found error to 404 (src/lib/db/tenant-errors.ts), checked here on real database errors.
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { Prisma, PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";

import { POST as decideRequest } from "../src/app/api/inventory/usage-requests/[requestId]/status/route";
import { POST as decideBatch } from "../src/app/api/inventory/usage-requests/batches/[batchId]/decision/route";
import { signSessionToken } from "../src/lib/auth/session";
import { runAsCompany } from "../src/lib/db/company-context";
import { isCrossCompanyReferenceError } from "../src/lib/db/tenant-errors";
import { prisma } from "../src/lib/prisma";
import { assertMcTestDatabaseUrl, seedSyntheticRows } from "./lib/mc-test-db";
import { sessionClaimsFor } from "./lib/mc-session";

const A = "cmp_geofields";
const B = "cmp_mc_b";

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    assert.equal(await base.user.count(), 0, "start with an empty disposable database");
    await base.company.create({ data: { id: B, name: "MC Test B", code: "mc-test-b", status: "ACTIVE", blobPrefix: `c/${B}/` } });
    await seedSyntheticRows(base, { companyId: A, prefix: "mca", skipTables: ["Role"] });
    const b = await seedSyntheticRows(base, { companyId: B, prefix: "mcb", skipTables: ["Role"] });
    await base.$executeRawUnsafe(`UPDATE "InventoryUsageRequest" SET status = 'SUBMITTED', "decidedById" = NULL, "decidedAt" = NULL, "approvedMovementId" = NULL WHERE "companyId" = $1`, B);
    await base.$executeRawUnsafe(`UPDATE "InventoryUsageRequestBatch" SET status = 'SUBMITTED' WHERE "companyId" = $1`, B);
    const adminA = await base.user.create({ data: { companyId: A, email: "mc-dec-admin-a@example.invalid", fullName: "Office A", passwordHash: "synthetic", role: "OFFICE" } });
    const tokenA = await signSessionToken(sessionClaimsFor(adminA));
    const post = (path: string, body: unknown) => new NextRequest("http://localhost" + path, {
      method: "POST", headers: { cookie: "gf_session=" + tokenA, "content-type": "application/json" }, body: JSON.stringify(body)
    });
    const snapshot = async () => JSON.stringify(await base.$queryRawUnsafe(
      `SELECT r.id, r.status, r."decidedById", r."updatedAt", (SELECT count(*) FROM "InventoryMovement" m WHERE m."companyId" = $1)::int AS moves
       FROM "InventoryUsageRequest" r WHERE r."companyId" = $1 ORDER BY r.id`, B));

    // Usage request decisions.
    const bRequest = b.ids.get("InventoryUsageRequest")![0];
    const before = await snapshot();
    for (const body of [{ action: "approve" }, { action: "issue" }, { action: "reject", note: "not yours" }]) {
      const res = await decideRequest(post(`/api/inventory/usage-requests/${bRequest}/status`, body), { params: Promise.resolve({ requestId: bRequest }) });
      assert.equal(res.status, 404, `${body.action} B's request: ${res.status} ${await res.clone().text()}`);
      assert.deepEqual(await res.json(), { message: "Usage request not found." });
    }
    // Batch decision.
    const bBatch = b.ids.get("InventoryUsageRequestBatch")![0];
    const bLine = b.ids.get("InventoryUsageRequestBatchLine")![0];
    for (const action of ["approve", "reject"]) {
      const res = await decideBatch(post(`/api/inventory/usage-requests/batches/${bBatch}/decision`, { decisions: [{ lineId: bLine, action, note: "not yours" }] }), { params: Promise.resolve({ batchId: bBatch }) });
      assert.equal(res.status, 404, `${action} B's batch`);
    }
    assert.equal(await snapshot(), before, "B's requests, decisions and movements are unchanged");

    // The mapping itself, on real database errors.
    const caught = async (p: Promise<unknown>) => { try { await p; } catch (error) { return error; } assert.fail("expected an error"); };
    const fk = await caught(base.inventoryUsageRequest.update({ where: { id: bRequest }, data: { decidedById: adminA.id } }));
    assert.ok(fk instanceof Prisma.PrismaClientKnownRequestError && fk.code === "P2003", String(fk));
    assert.equal(isCrossCompanyReferenceError(fk), true, "composite FK (A's user on B's row) -> 404");
    const hidden = await caught(runAsCompany(A, () => prisma.inventoryUsageRequest.update({ where: { id: bRequest }, data: { decisionNote: "x" } })));
    assert.ok(hidden instanceof Prisma.PrismaClientKnownRequestError && hidden.code === "P2025", String(hidden));
    assert.equal(isCrossCompanyReferenceError(hidden), true, "B's row through A's scoped client -> 404");
    const raw = await caught(base.$executeRawUnsafe(`UPDATE "InventoryUsageRequest" SET "decidedById" = $1 WHERE id = $2`, adminA.id, bRequest));
    assert.equal(isCrossCompanyReferenceError(raw), true, `raw SQL FK violation (23503/23001) -> 404: ${String(raw).slice(0, 200)}`);
    const dup = await caught(base.user.create({ data: { companyId: A, email: adminA.email, fullName: "dup", passwordHash: "x", role: "FIELD" } }));
    assert.equal(isCrossCompanyReferenceError(dup), false, "unique violation is not a 404");
    assert.equal(isCrossCompanyReferenceError(new Error("boom")), false);
    assert.equal(await snapshot(), before);

    console.log("cross-company decisions passed: A approving/issuing/rejecting B's usage request or batch is 404 with nothing changed; FK/not-found errors map to 404");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
