// Pure checks for self-serve company creation and the setup wizard (post-launch item 3): details validation, the
// generated company code (same rule as the DB CHECK), name normalisation, the initial status constant, the flag
// default, and the wizard state machine (details never skippable, skip/resume, import marker, checklist totals).
import assert from "node:assert/strict";

import { COMPANY_COUNTRY_OPTIONS, companyCodeFromName, companyNameKey, NEW_COMPANY_INITIAL_STATUS, parseCompanyDetails, readCompanyProfile, reservedCompanyNameError } from "../src/lib/company-setup/profile";
import { ISO_3166_1_ALPHA_2, isIso3166Alpha2 } from "../src/lib/company-setup/iso-3166-1-alpha-2";
import { applySetupAction, buildSetupChecklist, EMPTY_SETUP_WIZARD_STATE, OPTIONAL_SETUP_STEPS, parseSetupWizardState } from "../src/lib/company-setup/wizard";
import { isCompanySignupEnabled } from "../src/lib/feature-flags";

const CODE_CHECK = (code: string) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(code) && code.length >= 3 && code.length <= 32 && !/^[0-9]+$/.test(code);

delete process.env.ENABLE_COMPANY_SIGNUP;
assert.equal(isCompanySignupEnabled(), false, "flag OFF by default");
for (const v of ["0", "false", "", "off"]) { process.env.ENABLE_COMPANY_SIGNUP = v; assert.equal(isCompanySignupEnabled(), false, v); }
for (const v of ["1", "true", "ON"]) { process.env.ENABLE_COMPANY_SIGNUP = v; assert.equal(isCompanySignupEnabled(), true, v); }
delete process.env.ENABLE_COMPANY_SIGNUP;
assert.equal(NEW_COMPANY_INITIAL_STATUS, "ACTIVE");

const ok = parseCompanyDetails({ name: "  Acme   Drilling ", country: "tz", defaultCurrency: "usd", timezone: "Africa/Nairobi", registrationNumber: " ", tin: "123-456" });
assert.deepEqual(ok, { ok: true, value: { name: "Acme Drilling", country: "TZ", defaultCurrency: "USD", timezone: "Africa/Nairobi", registrationNumber: null, tin: "123-456" } });
const bad = parseCompanyDetails({ name: "A", country: "Tanzania", defaultCurrency: "EUR", timezone: "Nowhere/Land" });
assert.equal(bad.ok, false);
if (!bad.ok) assert.deepEqual(Object.keys(bad.errors).sort(), ["country", "defaultCurrency", "name", "timezone"]);
assert.equal(parseCompanyDetails(null).ok, false);
assert.equal(parseCompanyDetails({ name: "Acme", country: "TZ", defaultCurrency: "TZS", timezone: "UTC" }).ok, true);

for (const code of ["ZZ", "XX", "AA", "UK", "EU", "T1"]) {
  const got = parseCompanyDetails({ name: "Acme", country: code, defaultCurrency: "TZS", timezone: "UTC" });
  assert.equal(got.ok, false, `country ${code} is not an official ISO 3166-1 alpha-2 code`);
  if (!got.ok) assert.ok(got.errors.country);
}
for (const code of ["TZ", "KE", "GB", "US", "CD", "ZA"]) {
  assert.equal(parseCompanyDetails({ name: "Acme", country: code, defaultCurrency: "TZS", timezone: "UTC" }).ok, true, code);
}
assert.equal(ISO_3166_1_ALPHA_2.length, 249);
assert.equal(new Set(ISO_3166_1_ALPHA_2).size, 249, "no duplicate codes");
for (const { code } of COMPANY_COUNTRY_OPTIONS) assert.ok(isIso3166Alpha2(code), `UI country ${code} is official`);
const validBase = { country: "TZ", defaultCurrency: "TZS", timezone: "UTC" };
const controlNames = [
  "Delta \u001b[2J\u001b[31mRED\u001b[0m Ltd",
  "Delta \u202eLtd",
  "Acme\u0007Co",
  "Acme\u009bCo",
  "Acme\u202aLtd",
  "Acme\u2066Ltd"
];
for (const name of controlNames) {
  const got = parseCompanyDetails({ ...validBase, name });
  assert.equal(got.ok, false, `control/bidi name must be rejected: ${JSON.stringify(name)}`);
  if (!got.ok) assert.ok(got.errors.name, `name error for ${JSON.stringify(name)}`);
}

for (const [name, suffix] of [["Acme Drilling", "3f9a1"], ["Ünïcødé Böre Ltd", "00000"], ["***", "abcde"], ["9", "12345"], ["A".repeat(200), "zz"], ["Mzuri & Sons (T) Ltd.", ""]] as const) {
  const code = companyCodeFromName(name, suffix);
  assert.ok(CODE_CHECK(code), `${name} -> ${code}`);
}
assert.equal(companyCodeFromName("Acme Drilling", "3f9a1"), "acme-drilling-3f9a1");
assert.equal(companyNameKey("  ACME   drilling "), companyNameKey("acme drilling"));

for (const name of ["GeoFields", "  geofields ", "GEVRO", "admin", "  Support  "]) {
  const got = parseCompanyDetails({ name, country: "TZ", defaultCurrency: "TZS", timezone: "UTC" });
  assert.equal(got.ok, false, `reserved name rejected on create: ${JSON.stringify(name)}`);
  if (!got.ok) assert.ok(got.errors.name);
  assert.ok(reservedCompanyNameError(name), name);
}
assert.equal(parseCompanyDetails({ name: "GeoFields Limited", country: "TZ", defaultCurrency: "TZS", timezone: "UTC" }).ok, true, "longer names that only start with a reserved word are allowed");
assert.equal(reservedCompanyNameError("GeoFields", "GeoFields"), null, "existing company may keep its own reserved name");
assert.equal(reservedCompanyNameError("  geofields ", "GeoFields"), null, "keeping own name is case and spacing insensitive");
assert.ok(reservedCompanyNameError("Gevro", "GeoFields"), "cannot change to a different reserved name");
assert.equal(reservedCompanyNameError("Kilima Drilling", "GeoFields"), null, "renaming away from a reserved name is allowed");
assert.equal(parseCompanyDetails({ name: "  geofields ", country: "TZ", defaultCurrency: "TZS", timezone: "UTC" }, { currentName: "GeoFields" }).ok, true, "edit of the existing reserved name succeeds");
assert.equal(parseCompanyDetails({ name: "Gevro", country: "TZ", defaultCurrency: "TZS", timezone: "UTC" }, { currentName: "GeoFields" }).ok, false, "edit to another reserved name is refused");

assert.equal(readCompanyProfile("{}"), null, "company #1 has no profile");
assert.equal(readCompanyProfile("not json"), null);
assert.deepEqual(readCompanyProfile(JSON.stringify({ profile: { country: "TZ", defaultCurrency: "TZS", timezone: "UTC" } })), { country: "TZ", defaultCurrency: "TZS", timezone: "UTC", registrationNumber: null, tin: null });

const now = new Date("2026-12-05T12:00:00Z");
let state = parseSetupWizardState(JSON.stringify(EMPTY_SETUP_WIZARD_STATE));
state = applySetupAction(state, "rigs", "skip", now);
state = applySetupAction(state, "rigs", "skip", now);
assert.deepEqual(state.skipped, ["rigs"], "skip is idempotent");
state = applySetupAction(state, "import", "skip", now);
state = applySetupAction(state, "import", "import_requested", now);
assert.deepEqual(state, { v: 1, skipped: ["rigs"], importRequestedAt: now.toISOString() }, "import marker clears its skip");
state = applySetupAction(state, "rigs", "resume", now);
assert.deepEqual(state.skipped, []);
assert.deepEqual(parseSetupWizardState(JSON.stringify({ skipped: ["details", "rigs", "rigs", 7] })).skipped, ["rigs"], "details can never be stored as skipped");

const none = Object.fromEntries(OPTIONAL_SETUP_STEPS.map((s) => [s, false])) as Record<(typeof OPTIONAL_SETUP_STEPS)[number], boolean>;
const list = buildSetupChecklist({ detailsDone: false, done: none, state: { v: 1, skipped: ["client"], importRequestedAt: null } });
assert.equal(list.total, 8);
assert.equal(list.steps[0].key, "details");
assert.equal(list.steps[0].optional, false);
assert.ok(list.left.includes("details"), "missing details are always left");
assert.ok(!list.left.includes("client"), "skipped is not left");
const doneClient = buildSetupChecklist({ detailsDone: true, done: { ...none, client: true }, state: { v: 1, skipped: ["client"], importRequestedAt: null } });
assert.equal(doneClient.steps.find((s) => s.key === "client")?.skipped, false, "done wins over skipped");
const all = buildSetupChecklist({ detailsDone: true, done: none, state: { v: 1, skipped: [...OPTIONAL_SETUP_STEPS], importRequestedAt: null } });
assert.equal(all.complete, true, "everything skipped is complete; skipping never blocks");
assert.deepEqual(OPTIONAL_SETUP_STEPS, ["import", "client", "rigs", "project_rates", "staff", "roles_reviewers", "cost_toggle"], "app order");
console.log("company setup lib passed: flag default OFF, initial status ACTIVE, details validation, code format, wizard state");
