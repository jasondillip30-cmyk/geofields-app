// PATCH /api/company-setup/profile (Frankie, Dec 5): an Admin of the current company may edit its details (name,
// country, currency, time zone, registration/TIN). Same validation as create. The name must be unique among the
// companies any current ACTIVE Admin of this company belongs to (the create rule, applied to the company's Admins).
// Scoped to the session company: a companyId in the body is ignored and another company cannot be changed. Non-Admins
// get 403. Invalid values get 400. A successful edit writes AuditLog company_profile_updated (before and after; no
// secrets). Local disposable Postgres only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";

import { GET as getProfile, PATCH as patchProfile } from "../src/app/api/company-setup/profile/route";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { memberFixtures } from "./lib/mc-member-fixtures";

const DETAILS = { country: "TZ", defaultCurrency: "TZS", timezone: "Africa/Dar_es_Salaam", registrationNumber: "REG-1", tin: "TIN-1" };

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const acme = await fx.company("cmp_pe_acme", "Acme Drilling");
    await base.company.update({ where: { id: acme }, data: { settingsJson: JSON.stringify({ profile: DETAILS }) } });
    const other = await fx.company("cmp_pe_other", "Other Co");
    const admin = await fx.member(acme, "pe-admin", "ADMIN");
    await fx.member(acme, "pe-admin2", "ADMIN");
    const manager = await fx.member(acme, "pe-mgr", "MANAGER");
    const field = await fx.member(acme, "pe-field", "FIELD");
    const otherAdmin = await fx.member(other, "pe-other", "ADMIN");
    // Same account as admin2 also belongs to Other Co (for the per-account / co-Admin uniqueness rule).
    await fx.member(other, "pe-admin2", "FIELD");

const patchAs = async (memberId: string, body: unknown) =>
      fx.json(patchProfile(fx.req("/api/company-setup/profile", await fx.token(memberId), "PATCH", body)));
    const getAs = async (memberId: string) =>
      fx.json(getProfile(fx.req("/api/company-setup/profile", await fx.token(memberId))));

    // Non-Admin: 403; nothing changes.
    const before = await base.company.findUniqueOrThrow({ where: { id: acme }, select: { name: true, settingsJson: true, updatedAt: true } });
    assert.equal((await patchAs(manager.id, { name: "Hacked", ...DETAILS })).status, 403);
    assert.equal((await patchAs(field.id, { name: "Hacked", ...DETAILS })).status, 403);
    const still = await base.company.findUniqueOrThrow({ where: { id: acme }, select: { name: true, settingsJson: true } });
    assert.deepEqual(still, { name: before.name, settingsJson: before.settingsJson });

    // Invalid values: 400, field errors, no write.
    for (const [bad, field] of [
      [{ ...DETAILS, name: "" }, "name"],
      [{ name: "Acme Drilling", ...DETAILS, country: "" }, "country"],
      [{ name: "Acme Drilling", ...DETAILS, defaultCurrency: "EUR" }, "defaultCurrency"],
      [{ name: "Acme Drilling", ...DETAILS, timezone: "Mars/Olympus" }, "timezone"],
      [{ name: "Acme Drilling", ...DETAILS, tin: "x".repeat(65) }, "tin"]
    ] as const) {
      const r = await patchAs(admin.id, bad);
      assert.equal(r.status, 400, `invalid ${field}: ${JSON.stringify(r.body)}`);
      assert.ok(r.body?.errors?.[field], `error on ${field}`);
    }
    assert.equal((await base.company.findUniqueOrThrow({ where: { id: acme } })).name, "Acme Drilling");

    // Reserved names are refused, but a company that already has one may keep it (case/spacing insensitive).
    const reserved = await patchAs(admin.id, { name: "GeoFields", ...DETAILS });
    assert.equal(reserved.status, 400, JSON.stringify(reserved.body));
    assert.ok(reserved.body?.errors?.name);
    assert.equal((await base.company.findUniqueOrThrow({ where: { id: acme } })).name, "Acme Drilling");
    await base.company.update({ where: { id: acme }, data: { name: "GeoFields" } });
    const keep = await patchAs(admin.id, { name: "  geofields ", ...DETAILS });
    assert.equal(keep.status, 200, JSON.stringify(keep.body));
    assert.equal((await base.company.findUniqueOrThrow({ where: { id: acme } })).name, "geofields");
    const changeReserved = await patchAs(admin.id, { name: "Gevro", ...DETAILS });
    assert.equal(changeReserved.status, 400, JSON.stringify(changeReserved.body));
    await base.company.update({ where: { id: acme }, data: { name: "Acme Drilling" } });

    // Per-account duplicate name: rejected (admin2 is an Admin of Acme and already belongs to "Other Co").
    const dup = await patchAs(admin.id, { name: "  other   CO ", ...DETAILS });
    assert.equal(dup.status, 409, JSON.stringify(dup.body));
    assert.ok(dup.body?.errors?.name || /already belong/i.test(String(dup.body?.message)));
    assert.equal((await base.company.findUniqueOrThrow({ where: { id: acme } })).name, "Acme Drilling");

    // Successful Admin edit: name and details change, AuditLog before/after, no secrets, code unchanged.
    const ok = await patchAs(admin.id, {
      name: "Acme Tanzania", country: "KE", defaultCurrency: "USD", timezone: "Africa/Nairobi", registrationNumber: "REG-9", tin: "TIN-9",
      companyId: other // must be ignored
    });
    assert.equal(ok.status, 200, JSON.stringify(ok.body));
    assert.equal(ok.body?.data?.name, "Acme Tanzania");
    assert.deepEqual(ok.body?.data?.profile, { country: "KE", defaultCurrency: "USD", timezone: "Africa/Nairobi", registrationNumber: "REG-9", tin: "TIN-9" });
    const after = await base.company.findUniqueOrThrow({ where: { id: acme } });
    assert.equal(after.name, "Acme Tanzania");
    assert.equal(after.code, "cmp-pe-acme"); // fixture code; must not change
    assert.deepEqual(JSON.parse(after.settingsJson).profile, { country: "KE", defaultCurrency: "USD", timezone: "Africa/Nairobi", registrationNumber: "REG-9", tin: "TIN-9" });
    const audits = await base.auditLog.findMany({ where: { companyId: acme, action: "company_profile_updated" }, orderBy: { createdAt: "desc" } });
    const audit = audits.find((row) => (JSON.parse(row.afterValueJson || "{}") as { name?: string }).name === "Acme Tanzania");
    assert.ok(audit, "audit row for the successful edit");
    assert.equal(audit.actorId, admin.id);
    const beforeVal = JSON.parse(audit.beforeValueJson || "{}") as Record<string, unknown>;
    const afterVal = JSON.parse(audit.afterValueJson || "{}") as Record<string, unknown>;
    assert.equal(beforeVal.name, "Acme Drilling");
    assert.equal(afterVal.name, "Acme Tanzania");
    assert.equal(beforeVal.country, "TZ");
    assert.equal(afterVal.country, "KE");
    const blob = JSON.stringify(audit);
    assert.ok(!/password|secret|token|AUTH_SECRET/i.test(blob), "audit must not log secrets");

    // Cannot reach another company: Other Co is unchanged, even with companyId in the body.
    const otherRow = await base.company.findUniqueOrThrow({ where: { id: other } });
    assert.equal(otherRow.name, "Other Co");
    assert.equal((await patchAs(otherAdmin.id, { name: "Other Co", ...DETAILS, companyId: acme })).status, 200);
    assert.equal((await base.company.findUniqueOrThrow({ where: { id: acme } })).name, "Acme Tanzania", "a session in Other Co cannot edit Acme");

    // GET is Admin-only and returns the current company only.
    const loaded = await getAs(admin.id);
    assert.equal(loaded.status, 200);
    assert.equal(loaded.body?.data?.name, "Acme Tanzania");
    assert.equal((await getAs(manager.id)).status, 403);

    // Same name (this company) is allowed; a unique name on the acting Admin's other memberships is allowed.
    assert.equal((await patchAs(admin.id, { name: "Acme Tanzania", country: "TZ", defaultCurrency: "TZS", timezone: "Africa/Dar_es_Salaam", registrationNumber: "", tin: "" })).status, 200);
    console.log("company profile edit passed: Admin edit + audit, non-Admin 403, no cross-company write, invalid 400, per-account duplicate name 409");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
