// Pure plan/trial/pilot/read-only rules (Jason 5 Dec + Frankie brief). No Prisma. SUSPENDED stays refused;
// trial expiry is read-only (views and exports still work) while status remains ACTIVE. Pilot expiry is read-only (views and exports still work) and Admins are sent to /choose-plan.
// The setup sandbox for new companies stays writable. mark-paid never unsuspends.
import { SINGLE_COMPANY_ID } from "@/lib/db/company-context";
import { isMarkPaidPlanCode, isPricedPlanCode, planByCode, selfServeTrialCodes, type PlanInterval, type PricedPlanCode } from "@/lib/plans/catalog";

export const TRIAL_DAYS = 30;
export const GEOFIELDS_COMPANY_ID = SINGLE_COMPANY_ID;
/** End of the complimentary pilot for company #1 (`cmp_geofields`) (EAT). */
export const GEOFIELDS_PILOT_ENDS_AT = new Date("2027-01-31T23:59:59+03:00");

export type CompanyPlanSnapshot = {
  id: string;
  status: string;
  lockedAt: Date | null;
  lockedReason: string | null;
  planCode: string | null;
  planInterval: string | null;
  trialStartedAt: Date | null;
  trialEndsAt: Date | null;
  trialExtensionUsedAt: Date | null;
  pilotEndsAt: Date | null;
  paidAt: Date | null;
};

export type AccessKind = "flag_off" | "suspended" | "sandbox" | "trial" | "pilot" | "paid" | "read_only" | "choose_plan";

export type CompanyAccess =
  | { kind: "flag_off" }
  | { kind: "suspended" }
  | { kind: "sandbox" }
  | { kind: "trial"; planCode: string; endsAt: Date; extensionUsed: boolean }
  | { kind: "pilot"; endsAt: Date }
  | { kind: "paid"; planCode: string | null }
  | { kind: "read_only"; reason: "trial_expired" | "payment_lapsed" }
  | { kind: "choose_plan" };

export type WriteDecision = { ok: boolean; status: number; code?: string; message?: string };

export class PlanDomainError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
    this.name = "PlanDomainError";
  }
}

export function planRouteError(error: unknown, fallback: string) {
  if (error instanceof PlanDomainError) {
    return { message: error.message, status: error.status };
  }
  return { message: fallback, status: 400 };
}


const DAY_MS = 24 * 60 * 60 * 1000;

export function defaultSingleCompanyPilot(_now: Date): CompanyPlanSnapshot {
  return {
    id: GEOFIELDS_COMPANY_ID,
    status: "ACTIVE",
    lockedAt: null,
    lockedReason: null,
    planCode: "pilot",
    planInterval: null,
    trialStartedAt: null,
    trialEndsAt: null,
    trialExtensionUsedAt: null,
    pilotEndsAt: new Date(GEOFIELDS_PILOT_ENDS_AT),
    paidAt: null
  };
}

export function companyAccess(row: CompanyPlanSnapshot, now: Date, flagOn: boolean): CompanyAccess {
  if (!flagOn) return { kind: "flag_off" };
  if (row.status !== "ACTIVE") return { kind: "suspended" };
  // paidAt wins over a leftover planCode "pilot", so mark-paid unlocks an expired (or current) pilot.
  if (row.paidAt) return { kind: "paid", planCode: row.planCode === "pilot" ? null : row.planCode };
  if (row.planCode === "pilot") {
    if (row.pilotEndsAt && row.pilotEndsAt.getTime() <= now.getTime()) return { kind: "choose_plan" };
    return { kind: "pilot", endsAt: row.pilotEndsAt ?? GEOFIELDS_PILOT_ENDS_AT };
  }
  if (row.trialEndsAt && row.trialEndsAt.getTime() > now.getTime()) {
    return { kind: "trial", planCode: row.planCode ?? "starter", endsAt: row.trialEndsAt, extensionUsed: Boolean(row.trialExtensionUsedAt) };
  }
  if (row.trialEndsAt && row.trialEndsAt.getTime() <= now.getTime()) {
    return { kind: "read_only", reason: row.lockedReason === "NON_PAYMENT" && !row.trialStartedAt ? "payment_lapsed" : "trial_expired" };
  }
  if (row.lockedReason === "NON_PAYMENT" && !row.paidAt) return { kind: "read_only", reason: "payment_lapsed" };
  return { kind: "sandbox" };
}

export function countdownForUser(access: CompanyAccess): { visibleToUsers: boolean; daysLeft: number | null; endsAt: Date | null } {
  if (access.kind === "trial") {
    const daysLeft = Math.max(0, Math.ceil((access.endsAt.getTime() - Date.now()) / DAY_MS));
    // Use endsAt vs a frozen now if the caller already computed access with `now` — daysLeft from endsAt-now wall clock
    // can drift in tests that pass a fake now. Prefer the access endsAt against the same clock as startTrial by
    // returning a function that tests can also compute. Here we expose endsAt and compute daysLeft from it vs Date.now()
    // only as a convenience for the UI. Tests should prefer daysLeftFrom(access, now).
    return { visibleToUsers: true, daysLeft, endsAt: access.endsAt };
  }
  if (access.kind === "pilot") {
    return { visibleToUsers: false, daysLeft: Math.max(0, Math.ceil((access.endsAt.getTime() - Date.now()) / DAY_MS)), endsAt: access.endsAt };
  }
  return { visibleToUsers: false, daysLeft: null, endsAt: null };
}

export function daysLeftFrom(access: CompanyAccess, now: Date): number | null {
  if (access.kind !== "trial" && access.kind !== "pilot") return null;
  return Math.max(0, Math.ceil((access.endsAt.getTime() - now.getTime()) / DAY_MS));
}

export function startTrial(row: CompanyPlanSnapshot, planCode: string, interval: PlanInterval, activeRigs: number, now: Date): CompanyPlanSnapshot {
  if (row.status !== "ACTIVE") throw new PlanDomainError("This company is not available.");
  if (row.lockedReason === "NON_PAYMENT") throw new PlanDomainError("This company is locked for non-payment.");
  if (row.paidAt) throw new PlanDomainError("This company is already marked paid.");
  if (row.trialStartedAt) throw new PlanDomainError("This company has already used its self-serve trial.");
  if (row.planCode === "pilot" && (!row.pilotEndsAt || row.pilotEndsAt.getTime() > now.getTime())) {
    throw new PlanDomainError("This company is on the complimentary pilot.");
  }
  if (!selfServeTrialCodes().includes(planCode as PricedPlanCode)) {
    throw new PlanDomainError("Business and Enterprise go to a Book a demo / guided pilot instead of a self-serve trial.");
  }
  const cap = planByCode(planCode).rigCap;
  if (cap != null && activeRigs > cap) throw new PlanDomainError(`This plan allows up to ${cap} rigs. Remove rigs or upgrade to a larger plan.`);
  const already = companyAccess(row, now, true);
  if (already.kind === "trial") throw new PlanDomainError("A trial is already in progress.");
  return {
    ...row,
    planCode,
    planInterval: interval,
    trialStartedAt: row.trialStartedAt ?? now,
    trialEndsAt: new Date(now.getTime() + TRIAL_DAYS * DAY_MS)
    // Do not clear lockedAt / lockedReason (NON_PAYMENT and SUSPENDED are refused above).
  };
}

export function extendTrial(row: CompanyPlanSnapshot, now: Date): CompanyPlanSnapshot {
  if (row.status !== "ACTIVE") throw new PlanDomainError("This company is not available.");
  if (row.lockedReason === "NON_PAYMENT") throw new PlanDomainError("This company is locked for non-payment.");
  if (row.trialExtensionUsedAt) throw new PlanDomainError("The trial extension has already been used once.");
  if (!row.trialEndsAt) throw new PlanDomainError("There is no trial to extend.");
  const from = row.trialEndsAt.getTime() > now.getTime() ? row.trialEndsAt : now;
  return {
    ...row,
    trialEndsAt: new Date(from.getTime() + TRIAL_DAYS * DAY_MS),
    trialExtensionUsedAt: now
    // Do not clear lockedAt / lockedReason.
  };
}

export function applyMarkPaid(row: CompanyPlanSnapshot, now: Date, planCode?: string | null): CompanyPlanSnapshot {
  if (row.status === "SUSPENDED" || row.status === "OFFBOARDING" || row.status === "DELETED") {
    return row; // never unsuspend or resurrect via mark-paid
  }
  const leavingPilot = row.planCode === "pilot";
  let nextPlanCode = row.planCode;
  if (leavingPilot) {
    if (!planCode || planCode === "pilot" || !isMarkPaidPlanCode(planCode)) {
      throw new PlanDomainError("Mark paid on a pilot company needs an explicit paid plan (starter, professional, or business).");
    }
    nextPlanCode = planCode;
  }
  return {
    ...row,
    status: "ACTIVE",
    paidAt: now,
    planCode: nextPlanCode,
    lockedAt: null,
    lockedReason: null
  };
}

export function applyMarkUnpaid(row: CompanyPlanSnapshot, now: Date): CompanyPlanSnapshot {
  if (row.status === "SUSPENDED") return row;
  return {
    ...row,
    paidAt: null,
    lockedAt: now,
    lockedReason: "NON_PAYMENT"
    // status stays ACTIVE so views and exports still work (SPEC DIFFERENCE vs LOCKED_UNPAID hard lock)
  };
}

/** After unsuspend, status is ACTIVE (sessions work again) but a plan read-only lock is restored when the plan rules require it. Flag off: clear the lock. */
export function planLockAfterUnsuspend(
  row: CompanyPlanSnapshot,
  now: Date,
  flagOn: boolean,
  priorLockedReason: string | null = row.lockedReason
): { lockedAt: Date | null; lockedReason: "NON_PAYMENT" | null } {
  if (!flagOn) return { lockedAt: null, lockedReason: null };
  const access = companyAccess(
    {
      ...row,
      status: "ACTIVE",
      lockedReason: priorLockedReason === "NON_PAYMENT" ? "NON_PAYMENT" : null,
      lockedAt: priorLockedReason === "NON_PAYMENT" ? (row.lockedAt ?? now) : null
    },
    now,
    true
  );
  if (access.kind === "read_only" && access.reason === "payment_lapsed") {
    return {
      lockedAt: priorLockedReason === "NON_PAYMENT" && row.lockedAt ? row.lockedAt : now,
      lockedReason: "NON_PAYMENT"
    };
  }
  return { lockedAt: null, lockedReason: null };
}

export function rigCapRefusal(row: CompanyPlanSnapshot, nextCount: number): { message: string } | null {
  const access = companyAccess(row, new Date(), true);
  if (access.kind === "flag_off" || access.kind === "pilot") return null;
  const code = row.planCode && isPricedPlanCode(row.planCode) ? row.planCode : access.kind === "sandbox" || access.kind === "choose_plan" ? "starter" : row.planCode;
  if (!code || !isPricedPlanCode(code)) return null;
  const cap = planByCode(code).rigCap;
  if (cap == null || nextCount <= cap) return null;
  return { message: `Your ${planByCode(code).name} plan allows up to ${cap} rigs. Upgrade to add another.` };
}

const PLAN_WRITE = [/^\/api\/plans(?:\/|$)/, /^\/api\/platform(?:\/|$)/];
const SETUP_WRITE = [
  /^\/api\/company-setup(?:\/|$)/,
  /^\/api\/invites(?:\/|$)/,
  /^\/api\/join-links(?:\/|$)/,
  /^\/api\/members(?:\/|$)/,
  /^\/api\/employees(?:\/|$)/,
  /^\/api\/clients(?:\/|$)/,
  /^\/api\/projects(?:\/|$)/,
  /^\/api\/rigs(?:\/|$)/,
  /^\/api\/inventory(?:\/|$)/,
  /^\/api\/account(?:\/|$)/,
  /^\/api\/auth(?:\/|$)/
];

function isExportPath(path: string) {
  return /\/export(?:\/|$)/.test(path) || /\/download(?:\/|$)/.test(path);
}

function isPlanWrite(path: string) {
  return PLAN_WRITE.some((re) => re.test(path));
}

function isSetupWrite(path: string) {
  return SETUP_WRITE.some((re) => re.test(path));
}

export function evaluateWrite(row: CompanyPlanSnapshot, now: Date, flagOn: boolean, method: string, path: string): WriteDecision {
  const access = companyAccess(row, now, flagOn);
  if (access.kind === "flag_off") return { ok: true, status: 200 };
  if (access.kind === "suspended") {
    return { ok: false, status: 403, code: "company_inactive", message: "This company account is not active." };
  }
  const mutating = !["GET", "HEAD", "OPTIONS"].includes(method.toUpperCase());
  if (!mutating) return { ok: true, status: 200 };
  if (isPlanWrite(path)) return { ok: true, status: 200 };
  if (access.kind === "read_only" || access.kind === "choose_plan") {
    if (isExportPath(path)) return { ok: true, status: 200 };
    if (access.kind === "choose_plan") {
      return { ok: false, status: 403, code: "choose_plan", message: "The complimentary pilot has ended. Choose a plan to continue live work." };
    }
    const payment = access.reason === "payment_lapsed";
    return {
      ok: false,
      status: 403,
      code: "upgrade_required",
      message: payment
        ? "This company is read-only because payment has lapsed. Request an invoice or wait for the operator to mark it paid."
        : "Your trial has ended. This company is read-only. Upgrade or request an invoice to keep writing."
    };
  }
  if (access.kind === "sandbox") {
    if (isSetupWrite(path) || isExportPath(path)) return { ok: true, status: 200 };
    return { ok: false, status: 403, code: "start_trial", message: "Start a trial to use live production features." };
  }
  return { ok: true, status: 200 };
}

/** Admins of an expired-pilot (choose_plan) company are sent to /choose-plan. The page itself is not redirected. */
export function choosePlanAdminRedirect(input: {
  role: string;
  accessKind: string;
  pathname: string;
  isPlatformAdmin?: boolean;
}): string | null {
  if (input.accessKind !== "choose_plan") return null;
  if (input.role !== "ADMIN") return null;
  const path = input.pathname.split(/[?#]/)[0];
  // Protocol-relative or odd paths (//...) fail closed: send the Admin to /choose-plan.
  if (path.startsWith("//")) return "/choose-plan";
  if (!path.startsWith("/")) return null;
  if (path === "/choose-plan" || path.startsWith("/api/") || path === "/login") return null;
  // F-PL14: account settings stay reachable; /platform/* only for allowlisted operators.
  if (path === "/account" || path.startsWith("/account/")) return null;
  if (path === "/platform" || path.startsWith("/platform/")) {
    return input.isPlatformAdmin ? null : "/choose-plan";
  }
  return "/choose-plan";
}
