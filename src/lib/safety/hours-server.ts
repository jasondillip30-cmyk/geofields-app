// Manual hours worked for LTIFR / TRIFR (dec4 spec §4): tenant-scoped (the request's scoped Prisma client), audited in the same transaction.
// Who may enter, list or delete hours: an Admin, or a safety reviewer (an active Manager or Admin flagged as reviewer).
// Anyone who can open the safety area may read the rates (LTIFR / TRIFR); the server still refuses hours writes for everyone else.
import { Prisma, type UserRole } from "@prisma/client";

import { recordAuditLog } from "@/lib/audit";
import { prisma } from "@/lib/prisma";
import { SafetyInputError, safetyDate, safetyText } from "@/lib/safety-incident-server";
import { injuryRates } from "@/lib/safety/injury-rates";
import { resolveHours, type HoursScope } from "@/lib/safety/hours-sources";
import { canManageSafetyHours } from "@/lib/safety/hours-screen";

export { canManageSafetyHours };

export const SAFETY_HOURS_AUDIT_MODULE = "safety-hours";
export const SAFETY_HOURS_ENTITY = "SafetyHoursWorked";
const MAX_HOURS = 9_999_999_999.99;

type Actor = { id: string; name: string; role: UserRole; canReview: boolean };

export function assertHoursAccess(actor: { role: UserRole; canReview: boolean }) {
  if (!canManageSafetyHours(actor)) throw new SafetyInputError("Only an Admin or a safety reviewer can manage hours worked.", 403);
}

const ymd = (d: Date) => d.toISOString().slice(0, 10);

/** Hours as a plain decimal with at most 2 places, above zero. Strings and numbers are accepted; anything else is refused. */
export function parseHoursInput(value: unknown): string {
  const text = typeof value === "number" && Number.isFinite(value) ? String(value) : typeof value === "string" ? value.trim() : "";
  if (!/^\d{1,10}(\.\d{1,2})?$/.test(text) || Number(text) <= 0 || Number(text) > MAX_HOURS) {
    throw new SafetyInputError("Enter hours worked as a number above zero, with at most 2 decimal places.");
  }
  return text.includes(".") ? text : `${text}.00`;
}

export function parseScope(input: { periodStart?: unknown; periodEnd?: unknown; projectId?: unknown }): HoursScope {
  const start = safetyDate(input.periodStart, "period start", true);
  const end = safetyDate(input.periodEnd, "period end", true);
  if (end.getTime() < start.getTime()) throw new SafetyInputError("The period end cannot be before the start.");
  const yearOf = (date: Date) => date.getUTCFullYear();
  if (yearOf(start) < 2000 || yearOf(start) > 2100 || yearOf(end) < 2000 || yearOf(end) > 2100) {
    throw new SafetyInputError("Enter a period between 2000 and 2100.");
  }
  // A non-string projectId used to be treated as company-wide (empty text). Refuse it instead (Scout F-L1).
  if (input.projectId !== undefined && input.projectId !== null && input.projectId !== "") {
    if (typeof input.projectId !== "string") throw new SafetyInputError("Enter a valid project reference.");
  }
  const projectId = safetyText(input.projectId, "project reference", 100) || null;
  return { periodStart: ymd(start), periodEnd: ymd(end), projectId };
}

async function assertProject(projectId: string | null) {
  if (projectId && !(await prisma.project.findUnique({ where: { id: projectId }, select: { id: true } }))) throw new SafetyInputError("The project was not found.", 404);
}

const scopeWhere = (scope: HoursScope) => ({ projectId: scope.projectId, periodStart: new Date(`${scope.periodStart}T00:00:00.000Z`), periodEnd: new Date(`${scope.periodEnd}T00:00:00.000Z`) });
const snapshot = (row: { id: string; projectId: string | null; periodStart: Date; periodEnd: Date; hours: Prisma.Decimal; version: number; note: string | null }) =>
  ({ id: row.id, projectId: row.projectId, periodStart: ymd(row.periodStart), periodEnd: ymd(row.periodEnd), hours: row.hours.toFixed(2), version: row.version, note: row.note });

/** Create or replace the one MANUAL figure for the scope and exact period. Audited (before and after) in the same transaction. */
export async function saveManualHours(actor: Actor, input: Record<string, unknown>) {
  assertHoursAccess(actor);
  const scope = parseScope(input);
  const hours = parseHoursInput(input.hours);
  const note = safetyText(input.note, "a note", 200) || null;
  await assertProject(scope.projectId);
  try {
    return await prisma.$transaction(async (tx) => {
      const existing = await tx.safetyHoursWorked.findFirst({ where: scopeWhere(scope) });
      const data = { hours, note, source: "MANUAL", enteredById: actor.id };
      if (existing && existing.hours.toFixed(2) === hours && (existing.note ?? null) === note) {
        return { created: false, row: snapshot(existing) };
      }
      if (!existing) {
        const row = await tx.safetyHoursWorked.create({ data: { ...data, projectId: scope.projectId, periodStart: scopeWhere(scope).periodStart, periodEnd: scopeWhere(scope).periodEnd } });
        const after = snapshot(row);
        await recordAuditLog({
          db: tx, module: SAFETY_HOURS_AUDIT_MODULE, entityType: SAFETY_HOURS_ENTITY, entityId: row.id,
          action: "hours_entered",
          description: `${actor.name} entered manual hours worked for ${scope.periodStart} to ${scope.periodEnd}${scope.projectId ? " (one project)" : " (whole company)"}.`,
          before: null, after,
          actor: { id: actor.id, name: actor.name, role: actor.role }
        });
        return { created: true, row: after };
      }
      const bumped = await tx.safetyHoursWorked.updateMany({
        where: { id: existing.id, version: existing.version },
        data: { ...data, version: { increment: 1 } }
      });
      if (bumped.count !== 1) throw new SafetyInputError("Someone saved this period just now. Refresh and try again.", 409);
      const row = await tx.safetyHoursWorked.findUniqueOrThrow({ where: { id: existing.id } });
      const after = snapshot(row);
      await recordAuditLog({
        db: tx, module: SAFETY_HOURS_AUDIT_MODULE, entityType: SAFETY_HOURS_ENTITY, entityId: row.id,
        action: "hours_changed",
        description: `${actor.name} changed manual hours worked for ${scope.periodStart} to ${scope.periodEnd}${scope.projectId ? " (one project)" : " (whole company)"}.`,
        before: snapshot(existing), after,
        actor: { id: actor.id, name: actor.name, role: actor.role }
      });
      return { created: false, row: after };
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2002" || error.code === "P2034")) throw new SafetyInputError("Someone saved this period just now. Refresh and try again.", 409);
    throw error;
  }
}

export async function deleteManualHours(actor: Actor, id: string) {
  assertHoursAccess(actor);
  return prisma.$transaction(async (tx) => {
    const existing = await tx.safetyHoursWorked.findUnique({ where: { id } });
    if (!existing) throw new SafetyInputError("Hours figure not found.", 404);
    const removed = await tx.safetyHoursWorked.deleteMany({ where: { id } });
    if (removed.count !== 1) throw new SafetyInputError("Hours figure not found.", 404);
    await recordAuditLog({
      db: tx, module: SAFETY_HOURS_AUDIT_MODULE, entityType: SAFETY_HOURS_ENTITY, entityId: id, action: "hours_deleted",
      description: `${actor.name} removed manual hours worked for ${ymd(existing.periodStart)} to ${ymd(existing.periodEnd)}.`,
      before: snapshot(existing), after: null, actor: { id: actor.id, name: actor.name, role: actor.role }
    });
    return { id };
  });
}

export async function listManualHours(actor: { role: UserRole; canReview: boolean }, projectId: string | null) {
  assertHoursAccess(actor);
  const rows = await prisma.safetyHoursWorked.findMany({ where: projectId ? { projectId } : {}, orderBy: [{ periodStart: "desc" }, { id: "desc" }], take: 200 });
  return rows.map(snapshot);
}

/** Counts and rates for a period (and project). Incidents by `occurredAt` (UTC dates, end day included), reviewed ones only, each counted once. */
export async function injuryRatesFor(actor: { role: UserRole; canReview: boolean }, input: { periodStart?: unknown; periodEnd?: unknown; projectId?: unknown }) {
  const scope = parseScope(input);
  await assertProject(scope.projectId);
  const { periodStart, periodEnd } = scopeWhere(scope);
  const [incidents, manual] = await Promise.all([
    prisma.safetyIncident.findMany({
      where: { occurredAt: { gte: periodStart, lt: new Date(periodEnd.getTime() + 86_400_000) }, confirmedImpact: { not: null }, ...(scope.projectId ? { projectId: scope.projectId } : {}) },
      select: { id: true, confirmedImpact: true }
    }),
    prisma.safetyHoursWorked.findFirst({ where: scopeWhere(scope), select: { hours: true } })
  ]);
  const resolved = await resolveHours(scope, manual ? manual.hours.toFixed(2) : null);
  const { counts, ltifr, trifr } = injuryRates(incidents.map((i) => i.confirmedImpact), resolved.used.hours);
  return {
    scope, counts, ltifr, trifr,
    canManageHours: canManageSafetyHours(actor),
    hours: { used: resolved.used.hours, source: resolved.used.source, manual: resolved.manual, auto: resolved.auto, needed: resolved.used.hours === null },
    note: resolved.used.hours === null ? "Hours needed: enter hours worked for this period to see the rates." : null
  };
}
