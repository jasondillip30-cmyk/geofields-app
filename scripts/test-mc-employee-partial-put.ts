// Sentinel B2-10: PUT /api/employees/[id] keeps the current value of every field the request leaves out: isActive
// (no deactivation by omission, no session bump) and the profile fields (no blanking). A sent value still applies;
// null clears a profile field. Local disposable Postgres only, synthetic data.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";

import { PUT } from "../src/app/api/employees/[employeeId]/route";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const admin = await fx.member(COMPANY_A, "admin", "ADMIN");
    const field = await fx.member(COMPANY_A, "field", "FIELD");
    await base.user.update({ where: { id: field.id }, data: { phone: "555-0100", title: "Driller", currentAssignment: "Rig 2", profileImageUrl: "/p.png" } });
    const put = async (body: Record<string, unknown>) => fx.json(PUT(fx.req(`/api/employees/${field.id}`, await fx.token(admin.id), "PUT", body), fx.params({ employeeId: field.id })));
    const row = () => base.user.findUniqueOrThrow({ where: { id: field.id }, select: { fullName: true, isActive: true, phone: true, title: true, currentAssignment: true, profileImageUrl: true, sessionVersion: true } });

    const before = await row();
    assert.equal((await put({ fullName: "Fx Renamed" })).status, 200);
    assert.deepEqual(await row(), { ...before, fullName: "Fx Renamed" }, "only the name changed; still active, profile kept, no session bump");

    assert.equal((await put({ fullName: "Fx Renamed", title: "  Lead driller ", phone: null })).status, 200);
    const after = await row();
    assert.equal(after.title, "Lead driller");
    assert.equal(after.phone, null, "null clears");
    assert.equal(after.currentAssignment, "Rig 2");
    assert.equal(after.isActive, true);

    assert.equal((await put({ fullName: "Fx Renamed", isActive: false })).status, 200);
    const off = await row();
    assert.equal(off.isActive, false);
    assert.ok(off.sessionVersion > after.sessionVersion, "deactivation bumps the session version");
    assert.equal((await put({ fullName: "Fx Again" })).status, 200);
    assert.equal((await row()).isActive, false, "an omitted isActive does not reactivate either");
    console.log("employee partial PUT passed: omitted isActive and profile fields keep their values; sent values apply");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
