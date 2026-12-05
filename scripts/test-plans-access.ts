// Plan/trial/pilot/read-only access (pure): one extension, countdown, writable rules, rig cap, suspended stays
// refused, GeoFields pilot default, mark-paid does not unsuspend. No database.
import assert from "node:assert/strict";

import {
  GEOFIELDS_COMPANY_ID,
  GEOFIELDS_PILOT_ENDS_AT,
  daysLeftFrom,
  TRIAL_DAYS,
  applyMarkPaid,
  companyAccess,
  countdownForUser,
  defaultGeoFieldsPilot,
  evaluateWrite,
  extendTrial,
  rigCapRefusal,
  startTrial,
  type CompanyPlanSnapshot
} from "../src/lib/plans/access";

const now = new Date("2026-12-10T12:00:00.000Z");
const base = (over: Partial<CompanyPlanSnapshot> = {}): CompanyPlanSnapshot => ({
  id: "cmp_acme",
  status: "ACTIVE",
  lockedAt: null,
  lockedReason: null,
  planCode: null,
  planInterval: null,
  trialStartedAt: null,
  trialEndsAt: null,
  trialExtensionUsedAt: null,
  pilotEndsAt: null,
  paidAt: null,
  ...over
});

// GeoFields default pilot end (EAT).
assert.equal(GEOFIELDS_PILOT_ENDS_AT.toISOString(), new Date("2027-01-31T23:59:59+03:00").toISOString());
assert.equal(TRIAL_DAYS, 30);
const seeded = defaultGeoFieldsPilot(now);
assert.equal(seeded.planCode, "pilot");
assert.equal(seeded.pilotEndsAt?.toISOString(), GEOFIELDS_PILOT_ENDS_AT.toISOString());
assert.equal(defaultGeoFieldsPilot(now).id, GEOFIELDS_COMPANY_ID);

assert.equal(companyAccess(base(), now, true).kind, "sandbox");
assert.equal(companyAccess(base(), now, false).kind, "flag_off");

const suspended = base({ status: "SUSPENDED", lockedAt: now, lockedReason: "MANUAL" });
assert.equal(companyAccess(suspended, now, true).kind, "suspended");
const susWrite = evaluateWrite(suspended, now, true, "POST", "/api/clients");
assert.equal(susWrite.ok, false);
assert.equal(susWrite.code, "company_inactive");
assert.equal(evaluateWrite(suspended, now, true, "GET", "/api/clients").ok, false, "suspended companies stay refused even on reads");
const paidButSuspended = applyMarkPaid(suspended, now);
assert.equal(paidButSuspended.status, "SUSPENDED", "mark-paid must not unsuspend");
assert.equal(companyAccess(paidButSuspended, now, true).kind, "suspended");

const trial = startTrial(base(), "starter", "monthly", 2, now);
assert.equal(trial.planCode, "starter");
assert.equal(trial.trialEndsAt?.toISOString(), new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString());
assert.equal(companyAccess(trial, now, true).kind, "trial");
assert.equal(daysLeftFrom(companyAccess(trial, now, true), now), 30);
assert.equal(countdownForUser(companyAccess(trial, now, true)).visibleToUsers, true);

assert.throws(() => startTrial(base(), "business", "monthly", 0, now), /Book a demo|guided pilot|self-serve/);
assert.throws(() => startTrial(base(), "enterprise", "monthly", 0, now), /Book a demo|contact/i);
assert.throws(() => startTrial(base(), "starter", "monthly", 4, now), /upgrade|rig/i);

const once = extendTrial(trial, now);
assert.equal(once.trialExtensionUsedAt?.toISOString(), now.toISOString());
assert.equal(once.trialEndsAt?.toISOString(), new Date(trial.trialEndsAt!.getTime() + 30 * 24 * 60 * 60 * 1000).toISOString());
assert.throws(() => extendTrial(once, now), /already|once/i);

const expired = { ...trial, trialEndsAt: new Date("2026-12-01T00:00:00.000Z") };
assert.equal(companyAccess(expired, now, true).kind, "read_only");
assert.equal(evaluateWrite(expired, now, true, "POST", "/api/drill-reports").ok, false);
assert.equal(evaluateWrite(expired, now, true, "GET", "/api/drill-reports").ok, true);
assert.equal(evaluateWrite(expired, now, true, "POST", "/api/reports/export").ok, true);
assert.equal(evaluateWrite(expired, now, true, "GET", "/api/clients").ok, true);
assert.ok(evaluateWrite(expired, now, true, "POST", "/api/expenses").message);

const afterExtendOnExpiry = extendTrial(expired, now);
assert.equal(companyAccess(afterExtendOnExpiry, now, true).kind, "trial");

const paid = applyMarkPaid(expired, now);
assert.equal(companyAccess(paid, now, true).kind, "paid");
assert.equal(evaluateWrite(paid, now, true, "POST", "/api/drill-reports").ok, true);

const sandbox = base();
assert.equal(evaluateWrite(sandbox, now, true, "POST", "/api/clients").ok, true);
assert.equal(evaluateWrite(sandbox, now, true, "POST", "/api/plans/start-trial").ok, true);
assert.equal(evaluateWrite(sandbox, now, true, "POST", "/api/drill-reports").ok, false);
assert.match(evaluateWrite(sandbox, now, true, "POST", "/api/drill-reports").code ?? "", /start_trial/);

const pilot = defaultGeoFieldsPilot(now);
assert.equal(companyAccess(pilot, now, true).kind, "pilot");
assert.equal(countdownForUser(companyAccess(pilot, now, true)).visibleToUsers, false, "pilot has no trial countdown for users");
assert.equal(evaluateWrite(pilot, now, true, "POST", "/api/drill-reports").ok, true);
assert.equal(rigCapRefusal(pilot, 100), null, "pilot has no rig cap");
const pilotEnded = { ...pilot, pilotEndsAt: new Date("2026-12-01T00:00:00.000Z") };
assert.equal(companyAccess(pilotEnded, now, true).kind, "choose_plan");
assert.notEqual(companyAccess(pilotEnded, now, true).kind, "read_only");
assert.equal(evaluateWrite(pilotEnded, now, true, "POST", "/api/drill-reports").ok, false);
assert.equal(evaluateWrite(pilotEnded, now, true, "POST", "/api/plans/start-trial").ok, true);

assert.ok(rigCapRefusal(trial, 3) === null);
assert.ok(rigCapRefusal(trial, 4)?.message);
assert.equal(rigCapRefusal(base({ planCode: "professional", paidAt: now }), 10), null);
assert.ok(rigCapRefusal(base({ planCode: "professional", paidAt: now }), 11));

assert.equal(evaluateWrite(trial, now, false, "POST", "/api/drill-reports").ok, true, "guards are off when the flag is off");

console.log("plans access passed: trial + one extension, read-only allows reads/exports, sandbox prompts start trial, pilot default, suspended stays refused, mark-paid cannot unsuspend");
