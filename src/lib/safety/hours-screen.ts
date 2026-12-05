// Display helpers for the safety hours and rates screen. Keep this module free of Prisma and React so tests can import it directly.
import { NOT_AVAILABLE } from "@/lib/safety/injury-rates";
import type { UserRole } from "@prisma/client";

export { NOT_AVAILABLE };

/** Admin, or an active safety reviewer. Used by the API and by the screen helpers. */
export function canManageSafetyHours(actor: { role: UserRole | string; canReview: boolean }) {
  return actor.role === "ADMIN" || actor.canReview;
}

export function formatSafetyRate(value: string | null | undefined) {
  return !value || value === NOT_AVAILABLE ? NOT_AVAILABLE : value;
}

export function formatHoursPeriod(periodStart: string, periodEnd: string) {
  return `${periodStart} to ${periodEnd}`;
}

export function hoursScopeLabel(projectId: string | null | undefined, projectName?: string | null) {
  if (!projectId) return "Whole company";
  return projectName?.trim() || "One project";
}

export function hoursSourceLabel(source: string | null | undefined) {
  if (source === "MANUAL") return "Manual";
  if (source === "TIMESHEET") return "Timesheet";
  if (source === "CREW_HOURS") return "Crew hours";
  return "—";
}

/** UTC calendar month containing `at`, as date-only strings the rates API expects. */
export function utcMonthPeriod(at = new Date()) {
  const start = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), 1));
  const end = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + 1, 0));
  return { periodStart: start.toISOString().slice(0, 10), periodEnd: end.toISOString().slice(0, 10) };
}

export function hoursMutationError(status: number, message?: string | null) {
  const text = typeof message === "string" && message.trim() ? message.trim() : "";
  if (status === 409) return text || "Someone saved this period just now. Refresh and try again.";
  if (status === 403) return text || "Only an Admin or a safety reviewer can manage hours worked.";
  if (status === 401) return text || "Sign in to continue.";
  return text || "Could not save hours worked.";
}

export function canManageSafetyHoursFromRates(payload: { canManageHours?: unknown } | null | undefined) {
  return payload?.canManageHours === true;
}

export function confirmDeleteHoursMessage(periodStart: string, periodEnd: string, scopeLabel: string) {
  return `Remove the hours worked figure for ${formatHoursPeriod(periodStart, periodEnd)} (${scopeLabel})? Rates for this period will show n/a until hours are entered again.`;
}

/** Gate used by the screen: hide the editor until the server says this viewer may manage hours. */
export function showHoursEditor(role: UserRole | string | null | undefined, canManageHours: boolean | null | undefined) {
  void role;
  return canManageHours === true;
}

/** F-L7: scroll the banner area into view whenever there is an error or a notice to read. */
export function shouldScrollHoursBanner(error: string | null | undefined, notice: string | null | undefined) {
  return Boolean(error?.trim() || notice?.trim());
}
