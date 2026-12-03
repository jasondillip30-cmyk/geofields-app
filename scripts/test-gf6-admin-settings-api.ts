// GF-6 Admin Settings, route level: access (Admin only, DB role + active), defaults, validation,
// required reason, audit + history (Admin only), version conflicts, rollback on audit failure,
// fail-closed reads, and a missing table. Disposable local Postgres with synthetic users only.
import assert from "node:assert/strict";
import { openGf5TestDb } from "./lib/gf5-route-test-harness";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

const S1 = "drilling.office_can_decide";
const S4 = "workshop.manager_can_approve_own_restock";
const S5 = "stock.office_can_approve_own_usage";

async function main() {
  const { prisma, user, request, call, params, rawDb } = await openGf5TestDb();
  const settings = await import("../src/app/api/admin/settings/route");
  const settingKey = await import("../src/app/api/admin/settings/[key]/route");
  const history = await import("../src/app/api/admin/settings/history/route");
  const capabilities = await import("../src/app/api/workflow-capabilities/route");
  const auditLogs = await import("../src/app/api/audit-logs/route");
  try {
    const [admin, admin2, manager, office, field, staff, mechanic] = await Promise.all([
      user("ADMIN"), user("ADMIN", "admin2"), user("MANAGER"), user("OFFICE"), user("FIELD"), user("STAFF"), user("MECHANIC")
    ]);
    const inactiveAdmin = await user("ADMIN", "inactive-admin", false);
    const demoted = await user("ADMIN", "demoted-admin");
    await prisma.user.update({ where: { id: demoted.id }, data: { role: "MANAGER" } }); // token still says ADMIN
    type Actor = typeof admin | null;
    const get = async (actor: Actor, code: number) => call(settings.GET(await request("/api/admin/settings", actor)), code, `GET settings as ${actor?.role ?? "anon"}`);
    const hist = async (actor: Actor, code: number, query = "") => call(history.GET(await request(`/api/admin/settings/history${query}`, actor)), code, `GET history${query} as ${actor?.role ?? "anon"}`);
    const put = async (actor: Actor, key: string, body: unknown, code: number, label = "") =>
      call(settingKey.PUT(await request(`/api/admin/settings/${encodeURIComponent(key)}`, actor, body, "PUT"), params({ key })), code, `PUT ${key} as ${actor?.role ?? "anon"} ${label}`);
    const settingsAudit = () => prisma.auditLog.count({ where: { module: "admin_settings" } });
    const valid = (value: boolean, expectedValue: boolean) => ({ value, expectedValue, reason: "GF6 synthetic test change" });

    // 8.1 access.
    await get(null, 401); await hist(null, 401); await put(null, S1, valid(false, true), 401);
    for (const actor of [manager, office, field, staff, mechanic, inactiveAdmin, demoted]) {
      await get(actor, 403); await hist(actor, 403); await put(actor, S1, valid(false, true), 403);
    }
    assert.equal(await prisma.appSetting.count(), 0);
    assert.equal(await settingsAudit(), 0);
    // /settings page: middleware maps it to settings:manage, which only ADMIN holds; nav item likewise.
    const { getPermissionForPath } = await import("../src/lib/auth/route-permissions");
    const { canAccess } = await import("../src/lib/auth/permissions");
    const { navItems } = await import("../src/lib/navigation");
    assert.equal(getPermissionForPath("/settings"), "settings:manage");
    assert.equal(navItems.find((entry) => entry.href === "/settings")?.permission, "settings:manage");
    assert.deepEqual((["ADMIN", "MANAGER", "OFFICE", "FIELD", "STAFF", "MECHANIC"] as const).filter((role) => canAccess(role, "settings:manage")), ["ADMIN"]);

    // 8.2.1 defaults on an empty table: S1-S3 and S5 ON, S4 OFF (A2 FINAL); all default.
    const defaults = await get(admin, 200);
    assert.equal(defaults.ready, true);
    const valueOf = (body: Record<string, any>, key: string) => body.data.find((row: { key: string }) => row.key === key); // eslint-disable-line @typescript-eslint/no-explicit-any
    assert.deepEqual(defaults.data.map((row: { code: string; value: boolean; isDefault: boolean }) => [row.code, row.value, row.isDefault]), [
      ["S1", true, true], ["S2", true, true], ["S3", true, true], ["S4", false, true], ["S5", true, true]
    ]);
    assert.deepEqual(valueOf(defaults, S5).approverCount, { office: 1, managers: 2 }); // incl. the demoted user

    // Capabilities: every active role gets booleans only (no keys, reasons, history).
    for (const actor of [admin, manager, office, field, staff, mechanic]) {
      const caps = await call(capabilities.GET(await request("/api/workflow-capabilities", actor)), 200, `caps ${actor.role}`);
      assert.ok(Object.values(caps.data).every((value) => typeof value === "boolean"));
      assert.doesNotMatch(JSON.stringify(caps), /drilling\.|workshop\.|stock\.|reason/);
    }
    await call(capabilities.GET(await request("/api/workflow-capabilities", null)), 401, "caps anon");
    const managerCaps = await call(capabilities.GET(await request("/api/workflow-capabilities", manager)), 200, "caps manager");
    assert.equal(managerCaps.data.canApproveOwnRestock, false);
    assert.equal(managerCaps.data.canDecideOfficeStockUse, false);

    // 8.4 validation: reason required (5-300), real booleans, known key, correct expectedValue.
    for (const body of [
      { value: false, expectedValue: true }, { value: false, expectedValue: true, reason: "   " },
      { value: false, expectedValue: true, reason: "abcd" }, { value: false, expectedValue: true, reason: "x".repeat(301) },
      { value: "false", expectedValue: true, reason: "valid reason" }, { value: 0, expectedValue: true, reason: "valid reason" },
      { value: null, expectedValue: true, reason: "valid reason" }, { value: false, reason: "valid reason" }
    ]) await put(admin, S1, body, 400, JSON.stringify(body).slice(0, 60));
    await put(admin, "drilling.unknown", valid(false, true), 400, "unknown key");
    await put(admin, "history", valid(false, true), 400, "reserved word key");
    await hist(admin, 404, "?key=drilling.unknown");
    await put(admin, S1, valid(false, false), 409, "wrong expectedValue");
    await put(admin, S1, valid(true, true), 200, "no-op");
    assert.equal(await prisma.appSetting.count(), 0);
    assert.equal(await settingsAudit(), 0);

    // A valid change: exactly one audit row with before/after/reason/actor.
    const changed = await put(admin, S1, { value: false, expectedValue: true, reason: "  Office is short-staffed this week  " }, 200);
    assert.deepEqual(changed.data, { key: S1, value: false, changed: true, version: 1 });
    const audits = await prisma.auditLog.findMany({ where: { module: "admin_settings" } });
    assert.equal(audits.length, 1);
    const [audit] = audits;
    assert.equal(audit.entityType, "app_setting"); assert.equal(audit.entityId, S1); assert.equal(audit.action, "setting_changed");
    assert.equal(audit.actorId, admin.id); assert.equal(audit.actorRole, "ADMIN"); assert.equal(audit.actorName, admin.fullName);
    assert.deepEqual(JSON.parse(audit.beforeValueJson || "null"), { value: true });
    assert.deepEqual(JSON.parse(audit.afterValueJson || "null"), { value: false, reason: "Office is short-staffed this week", version: 1 });
    assert.ok(Date.now() - audit.createdAt.getTime() < 60_000);
    const afterChange = await get(admin, 200);
    assert.equal(valueOf(afterChange, S1).value, false);
    assert.equal(valueOf(afterChange, S1).isDefault, false);
    assert.equal(valueOf(afterChange, S1).updatedByName, admin.fullName);
    await put(admin, S1, valid(false, false), 200, "no-op after change");
    assert.equal(await settingsAudit(), 1);

    // History: Admin only, newest first, with reason.
    const entries = await hist(admin, 200, `?key=${S1}`);
    assert.deepEqual(entries.data.map((row: { key: string; from: boolean; to: boolean; reason: string }) => [row.key, row.from, row.to, row.reason]),
      [[S1, true, false, "Office is short-staffed this week"]]);
    // Activity log: admin_settings rows are Admin only, even with an explicit module filter.
    for (const [actor, expected] of [[admin, 1], [manager, 0], [office, 0]] as const) {
      for (const query of ["", "?module=admin_settings"]) {
        const feed = await call(auditLogs.GET(await request(`/api/audit-logs${query}`, actor)), 200, `audit feed ${actor.role}${query}`);
        assert.equal(feed.data.filter((row: { module: string }) => row.module === "admin_settings").length, expected, `${actor.role} sees ${expected} settings rows`);
      }
    }
    assert.equal("POST" in auditLogs, false, "no client audit-log writes (forged settings rows impossible)");

    // Concurrent changes from two Admins with the same expectedValue: one 200, one 409.
    for (const [key, from] of [[S1, false], [S4, false], [S1, true]] as const) {
      const results = await Promise.all([admin, admin2].map(async (actor) =>
        (await settingKey.PUT(await request(`/api/admin/settings/${key}`, actor, valid(!from, from), "PUT"), params({ key }))).status));
      assert.deepEqual(results.sort(), [200, 409], `concurrent ${key}`);
    }
    assert.equal(await settingsAudit(), 4);
    await put(admin, S4, valid(false, true), 200, "reset S4");
    await put(admin, S1, valid(true, false), 200, "reset S1");
    assert.equal((await get(admin, 200)).data.every((row: { value: boolean; default: boolean }) => row.value === row.default), true);

    // Audit write failure rolls the change back (test-only trigger on this disposable DB).
    await rawDb.$executeRawUnsafe(`CREATE FUNCTION gf6_fail_audit() RETURNS trigger AS $$ BEGIN IF NEW.module = 'admin_settings' THEN RAISE EXCEPTION 'gf6 simulated audit failure'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await rawDb.$executeRawUnsafe(`CREATE TRIGGER gf6_fail_audit BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION gf6_fail_audit()`);
    const auditCount = await settingsAudit();
    const s5Before = await prisma.appSetting.findUnique({ where: { companyId_key: { companyId: "cmp_geofields", key: S5 } } });
    await put(admin, S5, valid(false, true), 500, "audit failure");
    assert.deepEqual(await prisma.appSetting.findUnique({ where: { companyId_key: { companyId: "cmp_geofields", key: S5 } } }), s5Before);
    assert.equal(valueOf(await get(admin, 200), S5).value, true);
    await rawDb.$executeRawUnsafe(`DROP TRIGGER gf6_fail_audit ON "AuditLog"`);
    await rawDb.$executeRawUnsafe(`DROP FUNCTION gf6_fail_audit()`);
    assert.equal(await settingsAudit(), auditCount);

    // 8.5.1 corrupted value: stricter value, flagged as needing attention; an Admin can repair it.
    await prisma.appSetting.upsert({ where: { companyId_key: { companyId: "cmp_geofields", key: S5 } }, create: { key: S5, valueJson: "banana" }, update: { valueJson: "banana" } });
    const corrupt = valueOf(await get(admin, 200), S5);
    assert.equal(corrupt.value, false); assert.equal(corrupt.needsAttention, true); assert.equal(corrupt.isDefault, false);
    await put(admin, S5, valid(true, false), 200, "repair corrupt");
    assert.equal(valueOf(await get(admin, 200), S5).needsAttention, false);

    // 8.5.2 settings read errors: GET and capabilities 503 (decision endpoints: switches test).
    await rawDb.$executeRawUnsafe(`ALTER TABLE "AppSetting" RENAME COLUMN "valueJson" TO "gf6_broken"`);
    await get(admin, 503);
    await call(capabilities.GET(await request("/api/workflow-capabilities", office)), 503, "caps on broken settings");
    await put(admin, S1, valid(true, true), 503, "write on broken settings");
    await rawDb.$executeRawUnsafe(`ALTER TABLE "AppSetting" RENAME COLUMN "gf6_broken" TO "valueJson"`);

    // 8.2.5 table missing (code deployed before the migration): defaults, writes 503, no 500.
    await rawDb.$executeRawUnsafe(`ALTER TABLE "AppSetting" RENAME TO "gf6_hidden_settings"`);
    const missing = await get(admin, 200);
    assert.equal(missing.ready, false);
    assert.equal(missing.data.every((row: { value: boolean; default: boolean; isDefault: boolean }) => row.value === row.default && row.isDefault), true);
    await put(admin, S1, valid(false, true), 503, "write without table");
    await rawDb.$executeRawUnsafe(`ALTER TABLE "gf6_hidden_settings" RENAME TO "AppSetting"`);
    console.log("GF-6 settings API passed: Admin-only (DB role + active), defaults S1-S3/S5 ON and S4 OFF, reason 5-300 required, audited once per change, history Admin-only, 409 on conflicts, rollback on audit failure, fail-closed reads, missing table = defaults.");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
