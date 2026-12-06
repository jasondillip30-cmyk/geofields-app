// release/launch-integrated (Sentinel Option B-minus) invariants. No database needed.
//  1. Self-serve sign-up / create-company and plans are OFF when their env flags are unset.
//  2. Notifications and export are not in the build at all (no flag, no routes, no migration), so they are OFF.
//  3. The redesign cost helper (COST_KEYS via isCostKey) covers every key in response-money.ts RESPONSE_MONEY_KEYS (24).
//  4. The deploy chain (prisma/migrations) is exactly the expected 35 folders in order; the rate_history contract step and the
//     MC contract steps stay in prisma/contract-migrations (never run by `prisma migrate deploy`).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";

import { RESPONSE_MONEY_KEYS } from "../src/lib/auth/response-money";
import { isCostKey } from "../src/lib/cost-visibility";
import { isCompanyPlansEnabled, isCompanySignupEnabled } from "../src/lib/feature-flags";

for (const flag of ["ENABLE_COMPANY_SIGNUP", "ENABLE_COMPANY_PLANS", "ENABLE_NOTIFICATIONS"]) delete process.env[flag];
assert.equal(isCompanySignupEnabled(), false, "ENABLE_COMPANY_SIGNUP unset => sign-up / create-company OFF");
assert.equal(isCompanyPlansEnabled(), false, "ENABLE_COMPANY_PLANS unset => plans OFF");

const tracked = execFileSync("git", ["ls-files"], { encoding: "utf8" }).split("\n").filter(Boolean);
const grepTracked = (pattern: string) => {
  try {
    return execFileSync("git", ["grep", "-l", "-e", pattern, "--", "src", "prisma"], { encoding: "utf8" }).split("\n").filter(Boolean);
  } catch {
    return [];
  }
};
assert.deepEqual(grepTracked("ENABLE_NOTIFICATIONS"), [], "notifications flag is not in the build");
assert.deepEqual(tracked.filter((f) => /^src\/(app\/api\/notifications|lib\/notifications)\//.test(f) || /notification-bell/.test(f)), [], "no notifications code");
assert.deepEqual(tracked.filter((f) => /^src\/(app\/api\/exports|app\/reports\/export|lib\/export)\//.test(f)), [], "no export code");

const missing = [...RESPONSE_MONEY_KEYS].filter((key) => !isCostKey(key));
assert.equal(RESPONSE_MONEY_KEYS.size, 24, "response-money key list is the 24-key list");
assert.deepEqual(missing, [], `COST_KEYS must cover every RESPONSE_MONEY_KEYS entry; missing: ${missing.join(", ")}`);

const EXPECTED_CHAIN = [
  "20260405010000_postgresql_baseline", "20260417110000_inventory_usage_context_prerequisite", "20260417120000_inventory_usage_request_batches",
  "20261110120000_inventory_shortage_replenishment", "20261110130000_reconcile_operational_schema", "20261111120000_project_operational_closeout",
  "20261112120000_drilling_approval_consumables", "20261112130000_inventory_movement_reversals", "20261112140000_project_operating_costs",
  "20261112150000_workshop_daily_updates", "20261113120000_offline_drilling_submission", "20261113130000_drilling_shift",
  "20261117120000_safety_incidents", "20261117130000_employee_safety_reviewer",
  // new vs prod (c61aae8 ends at 20261117130000):
  "20261201200000_app_settings", "20261202180000_gf9_list_indexes", "20261202190000_gf9_project_rig_indexes",
  "20261203100000_mc_company_expand", "20261203100100_mc_company_backfill_not_null", "20261203100200_mc_composite_tenant_fks",
  "20261203100400_mc_company_scoped_uniques", "20261203100600_mc_user_session_version", "20261203100700_mc_company_leading_indexes",
  "20261203100800_mc_login_throttle", "20261204100000_mc_accounts_expand", "20261204100010_mc_login_session_membership_cascade",
  "20261204100020_mc_auth_throttle", "20261204120000_wave2_drilling_summary_expand", "20261204140000_wave2_audited_replace",
  "20261204150000_wave2_billing_feed", "20261204160000_wave2_cost_visibility", "20261204170000_wave2_safety_hours",
  "20261205190000_company_plans", "20261205210000_invoice_request_one_open", "20261206153000_post_launch_setup_standby_billing"
];
const chain = readdirSync("prisma/migrations", { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).sort();
assert.deepEqual(chain, EXPECTED_CHAIN, "deploy chain is exactly the 35 expected migrations");
assert.ok(!chain.some((m) => /rate_history|notification/.test(m)), "no rate_history contract or notifications migration in the deploy chain");
assert.ok(existsSync("prisma/contract-migrations/20261204180000_wave2_rate_history/migration.sql"), "rate_history contract is held as a separate contract step");

console.log("launch flags passed: sign-up/create-company and plans OFF by default, notifications/export absent, COST_KEYS covers all 24 response-money keys, deploy chain is the 35 expected migrations with no contract step");
