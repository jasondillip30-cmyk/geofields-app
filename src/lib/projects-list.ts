import { drillingWorkDate } from "@/lib/drilling-shifts";
// Redesign A slice 1 section 7: helpers for the project list cards (name, client, rig, last plod date, Log today's plod). Pure, no money.

/** "2 Dec 2026" (day, short month, year) from an ISO date or date-time; null for a missing or invalid value. Uses the calendar date as written (UTC). */
export function formatPlodDate(value: string | Date | null | undefined): string | null {
  if (!value) return null;
  const parsed = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(parsed.getTime())) return null;
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${parsed.getUTCDate()} ${months[parsed.getUTCMonth()]} ${parsed.getUTCFullYear()}`;
}

/** Newest report date per project, as the ISO string from the API. Reads only the project id and the date: no amount field is touched. */
export function latestPlodDateByProject(reports: ReadonlyArray<{ projectId?: unknown; date?: unknown }>): Map<string, string> {
  const latest = new Map<string, string>();
  for (const report of reports) {
    if (!report || typeof report.projectId !== "string" || typeof report.date !== "string") continue;
    const time = new Date(report.date).getTime();
    if (Number.isNaN(time)) continue;
    const current = latest.get(report.projectId);
    if (!current || time > new Date(current).getTime()) latest.set(report.projectId, report.date);
  }
  return latest;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Scout F-RA1: "today" in the plod and project-list headers is the plod work day (Africa/Dar_es_Salaam), the same day the form fills in. */
export function formatPlodToday(now = new Date()): string {
  return formatPlodDate(drillingWorkDate(now)) ?? formatLocalDay(now);
}

/** "5 Dec 2026" for a moment in the viewer's own time zone. */
export function formatLocalDay(value: Date): string {
  return `${value.getDate()} ${MONTHS[value.getMonth()]} ${value.getFullYear()}`;
}

/** The card sub line in the mockup: "Client · RIG-A · RIG-B" (assigned, then backup rig), skipping what is missing. */
export function projectRigLine(project: {
  client?: { name?: string | null } | null;
  assignedRig?: { rigCode?: string | null } | null;
  backupRig?: { rigCode?: string | null } | null;
}): string {
  return [project.client?.name, project.assignedRig?.rigCode, project.backupRig?.rigCode].filter((part): part is string => Boolean(part)).join(" · ");
}
