// Plan/trial/pilot/read-only access (pure): one extension, countdown, writable rules, rig cap, suspended stays
// refused, company #1 pilot default, mark-paid does not unsuspend. No database.
import assert from "node:assert/strict";

import {
  GEOFIELDS_COMPANY_ID,
  GEOFIELDS_PILOT_ENDS_AT,
  daysLeftFrom,
  TRIAL_DAYS,
  applyMarkPaid,
  applyMarkUnpaid,
  planLockAfterUnsuspend,
  companyAccess,
  countdownForUser,
  defaultSingleCompanyPilot,
  evaluateWrite,
  choosePlanAdminRedirect,
  planRouteError,
  PlanDomainError,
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

// Company #1 default pilot end (EAT).
assert.equal(GEOFIELDS_PILOT_ENDS_AT.toISOString(), new Date("2027-01-31T23:59:59+03:00").toISOString());
assert.equal(TRIAL_DAYS, 30);
const seeded = defaultSingleCompanyPilot(now);
assert.equal(seeded.planCode, "pilot");
assert.equal(seeded.pilotEndsAt?.toISOString(), GEOFIELDS_PILOT_ENDS_AT.toISOString());
assert.equal(defaultSingleCompanyPilot(now).id, GEOFIELDS_COMPANY_ID);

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
assert.equal(applyMarkPaid(base({ status: "OFFBOARDING" }), now).status, "OFFBOARDING");
assert.equal(applyMarkPaid(base({ status: "DELETED" }), now).status, "DELETED");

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
assert.equal(evaluateWrite(expired, now, true, "POST", "/api/billing").ok, false, "there is no /api/billing route; the dead exemption is gone");
assert.equal(evaluateWrite(expired, now, true, "POST", "/api/safety-incidents").ok, false);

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

const pilot = defaultSingleCompanyPilot(now);
assert.equal(companyAccess(pilot, now, true).kind, "pilot");
assert.equal(countdownForUser(companyAccess(pilot, now, true)).visibleToUsers, false, "pilot has no trial countdown for users");
assert.equal(evaluateWrite(pilot, now, true, "POST", "/api/drill-reports").ok, true);
assert.equal(rigCapRefusal(pilot, 100), null, "pilot has no rig cap");
const pilotEnded = { ...pilot, pilotEndsAt: new Date("2026-12-01T00:00:00.000Z") };
assert.equal(companyAccess(pilotEnded, now, true).kind, "choose_plan");
assert.notEqual(companyAccess(pilotEnded, now, true).kind, "read_only");
assert.equal(evaluateWrite(pilotEnded, now, true, "POST", "/api/drill-reports").ok, false);
assert.equal(evaluateWrite(pilotEnded, now, true, "POST", "/api/clients").ok, false, "expired pilot is read-only; setup writes stop");
assert.equal(evaluateWrite(pilotEnded, now, true, "POST", "/api/clients").code, "choose_plan");
assert.equal(evaluateWrite(pilotEnded, now, true, "GET", "/api/clients").ok, true, "reads still work after the pilot ends");
assert.equal(evaluateWrite(pilotEnded, now, true, "POST", "/api/reports/export").ok, true, "exports still work after the pilot ends");
assert.equal(evaluateWrite(pilotEnded, now, true, "POST", "/api/plans/start-trial").ok, true);
assert.equal(choosePlanAdminRedirect({ role: "ADMIN", accessKind: "choose_plan", pathname: "/clients" }), "/choose-plan");
assert.equal(choosePlanAdminRedirect({ role: "ADMIN", accessKind: "choose_plan", pathname: "/choose-plan" }), null);
assert.equal(choosePlanAdminRedirect({ role: "MANAGER", accessKind: "choose_plan", pathname: "/clients" }), null);
assert.equal(choosePlanAdminRedirect({ role: "ADMIN", accessKind: "sandbox", pathname: "/clients" }), null);
// F-PL14: /account/* stays reachable; /platform/* only for allowlisted platform operators.
assert.equal(choosePlanAdminRedirect({ role: "ADMIN", accessKind: "choose_plan", pathname: "/account" }), null);
assert.equal(choosePlanAdminRedirect({ role: "ADMIN", accessKind: "choose_plan", pathname: "/account/security" }), null);
assert.equal(choosePlanAdminRedirect({ role: "ADMIN", accessKind: "choose_plan", pathname: "/platform/invoices", isPlatformAdmin: true }), null);
assert.equal(choosePlanAdminRedirect({ role: "ADMIN", accessKind: "choose_plan", pathname: "/platform/invoices", isPlatformAdmin: false }), "/choose-plan");
assert.equal(choosePlanAdminRedirect({ role: "ADMIN", accessKind: "choose_plan", pathname: "/platform/invoices" }), "/choose-plan", "a non-allowlisted user is still redirected");
// Protocol-relative or odd paths starting with // must fail closed (Sentinel).
assert.equal(choosePlanAdminRedirect({ role: "ADMIN", accessKind: "choose_plan", pathname: "//evil.example/phish" }), "/choose-plan");
assert.equal(choosePlanAdminRedirect({ role: "ADMIN", accessKind: "choose_plan", pathname: "//choose-plan" }), "/choose-plan");
assert.equal(choosePlanAdminRedirect({ role: "ADMIN", accessKind: "choose_plan", pathname: "//account/security" }), "/choose-plan");

// F-PL4: mark-paid on an expired pilot (GeoFields path after 2027-01-31T23:59:59+03:00) clears choose_plan.
const afterGeoPilot = new Date("2027-01-31T21:00:00.000Z"); // 2027-01-31T23:59:59+03:00 + 1s
assert.ok(afterGeoPilot.getTime() > GEOFIELDS_PILOT_ENDS_AT.getTime());
const geoAtEnd = defaultSingleCompanyPilot(afterGeoPilot);
assert.equal(companyAccess(geoAtEnd, afterGeoPilot, true).kind, "choose_plan");
assert.throws(() => applyMarkPaid(geoAtEnd, afterGeoPilot), /explicit paid plan|starter, professional, or business/i);
assert.throws(() => applyMarkPaid(geoAtEnd, afterGeoPilot, "pilot"), /explicit paid plan|pilot/i);
assert.throws(() => applyMarkPaid(geoAtEnd, afterGeoPilot, "enterprise"), /explicit paid plan|starter, professional, or business/i);
const geoPaid = applyMarkPaid(geoAtEnd, afterGeoPilot, "starter");
assert.equal(geoPaid.planCode, "starter", "mark-paid must not leave an ex-pilot company on plan code pilot");
assert.equal(companyAccess(geoPaid, afterGeoPilot, true).kind, "paid", "mark-paid must unlock an expired pilot");
assert.equal(evaluateWrite(geoPaid, afterGeoPilot, true, "POST", "/api/clients").ok, true);
assert.equal(evaluateWrite(geoPaid, afterGeoPilot, true, "POST", "/api/drill-reports").ok, true);

assert.ok(rigCapRefusal(trial, 3) === null);
assert.ok(rigCapRefusal(trial, 4)?.message);
assert.equal(rigCapRefusal(base({ planCode: "professional", paidAt: now }), 10), null);
assert.ok(rigCapRefusal(base({ planCode: "professional", paidAt: now }), 11));

assert.equal(evaluateWrite(trial, now, false, "POST", "/api/drill-reports").ok, true, "guards are off when the flag is off");
assert.equal(planRouteError(new PlanDomainError("This company is locked for non-payment."), "fallback").message, "This company is locked for non-payment.");
assert.equal(planRouteError(new Error("P1014 secret detail"), "Could not update billing state.").message, "Could not update billing state.");

// Unsuspend restores ACTIVE sessions but re-applies the plan read-only lock when the plan rules require it.
const expiredThenSuspended = { ...expired, status: "SUSPENDED" as const, lockedAt: now, lockedReason: "MANUAL" };
const trialLock = planLockAfterUnsuspend(expiredThenSuspended, now, true, "MANUAL");
assert.equal(trialLock.lockedReason, null, "an expired trial stays read-only from trialEndsAt; unsuspend must not label it NON_PAYMENT");
assert.equal(companyAccess({ ...expiredThenSuspended, status: "ACTIVE", ...trialLock }, now, true).kind, "read_only");
const unpaid = applyMarkUnpaid(paid, now);
assert.equal(unpaid.lockedReason, "NON_PAYMENT");
const lapsedNoTrial = applyMarkUnpaid(applyMarkPaid(base({ planCode: "starter" }), now), now);
assert.equal((companyAccess(lapsedNoTrial, now, true) as { reason?: string }).reason, "payment_lapsed");
assert.match(evaluateWrite(lapsedNoTrial, now, true, "POST", "/api/clients").message ?? "", /payment has lapsed/);
assert.doesNotMatch(evaluateWrite(lapsedNoTrial, now, true, "POST", "/api/clients").message ?? "", /trial has ended/);

// M1 / F-PL2 / F-PL3: start-trial and extend-trial never clear a NON_PAYMENT lock or a SUSPENDED
// company, and a company may start only one self-serve trial.
assert.throws(() => startTrial(suspended, "starter", "monthly", 0, now), /not available/);
assert.throws(() => extendTrial({ ...trial, status: "SUSPENDED", lockedReason: "MANUAL", lockedAt: now }, now), /not available/);
assert.throws(() => startTrial(expired, "starter", "monthly", 0, now), /already used|already had a trial/i);
assert.throws(() => startTrial(unpaid, "starter", "monthly", 0, now), /non-payment|locked/i);
assert.throws(() => startTrial({ ...pilotEnded, lockedReason: "NON_PAYMENT", lockedAt: now }, "starter", "monthly", 0, now), /non-payment|locked/i);

assert.throws(() => extendTrial({ ...expired, lockedReason: "NON_PAYMENT", lockedAt: now }, now), /non-payment|locked/i);
assert.equal(extendTrial(expired, now).lockedReason, expired.lockedReason, "extend-trial must not clear the lock fields");
const lapsedSuspended = { ...lapsedNoTrial, status: "SUSPENDED" as const, lockedAt: now, lockedReason: "MANUAL" };
const lapseLock = planLockAfterUnsuspend(lapsedSuspended, now, true, "NON_PAYMENT");
assert.equal(lapseLock.lockedReason, "NON_PAYMENT");
assert.equal((companyAccess({ ...lapsedSuspended, status: "ACTIVE", ...lapseLock }, now, true) as { reason?: string }).reason, "payment_lapsed");
assert.equal(planLockAfterUnsuspend(lapsedSuspended, now, false, "NON_PAYMENT").lockedReason, null, "flag off clears the lock");
const paidSuspended = { ...paid, status: "SUSPENDED" as const, lockedAt: now, lockedReason: "MANUAL" };
assert.equal(planLockAfterUnsuspend(paidSuspended, now, true, null).lockedReason, null, "a paid company does not come back read-only");
assert.equal(applyMarkPaid(lapsedSuspended, now).status, "SUSPENDED", "mark-paid still does not unsuspend an unpaid+suspended company");

console.log("plans access passed: trial + one extension, read-only allows reads/exports, sandbox prompts start trial, pilot default, suspended stays refused, mark-paid cannot unsuspend, unsuspend restores plan lock");
