// OP-1: one plod per project + hole + work date (UTC day) + shift. The route takes a transaction-scoped advisory lock on this key before
// it looks for an existing plod, so two syncs of the same plod cannot both pass the check. The key is built in SQL with the same
// normalisation (lower + btrim, "date"::date) as the unique index drafted for the follow-up migration, so lock, lookup and index agree.
import type { DrillingShift, Prisma, PrismaClient } from "@prisma/client";

type Db = Prisma.TransactionClient | Pick<PrismaClient, "$queryRaw">;

export const DUPLICATE_PLOD_MESSAGE = "Already logged for this shift. Open it to edit.";
export const PLOD_LOCK_TIMEOUT_MS = 3000;

export type PlodKey = { projectId: string; holeNumber: string; day: string; shift: DrillingShift };

export type ExistingPlod = {
  id: string;
  submittedById: string | null;
  rigId: string;
  approvalStatus: string;
  fromMeter: number;
  toMeter: number;
  workHours: number;
  standbyHours: number;
  rigMoves: number;
  delayHours: number;
};

/** No shift or an unreadable date means no key: legacy online reports without a shift are not de-duplicated. */
export function plodKeyOf(input: { projectId: string; holeNumber: string; date: string; shift: DrillingShift | undefined }): PlodKey | null {
  const holeNumber = input.holeNumber.trim();
  const parsed = new Date(input.date);
  if (!input.shift || !holeNumber || !Number.isFinite(parsed.getTime())) return null;
  return { projectId: input.projectId, holeNumber, day: parsed.toISOString().slice(0, 10), shift: input.shift };
}

export class PlodLockBusyError extends Error {
  constructor() {
    super("Another device is sending this report right now.");
  }
}

/**
 * Waits for the key's lock until the transaction ends. The wait is bounded (lock_timeout), so a stuck holder gives a retryable 503
 * instead of pinning a connection. The previous lock_timeout is put back once we hold the lock, so later statements in the same
 * transaction (for example the project row lock) behave exactly as before.
 */
export async function lockPlodKey(tx: Prisma.TransactionClient, key: PlodKey) {
  const [{ previous }] = await tx.$queryRaw<Array<{ previous: string }>>`SELECT current_setting('lock_timeout') AS previous`;
  await tx.$queryRaw`SELECT set_config('lock_timeout', ${`${PLOD_LOCK_TIMEOUT_MS}ms`}, true)`;
  try {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('gf:plod:' || ${key.projectId} || '|' || lower(btrim(${key.holeNumber})) || '|' || ${key.day} || '|' || ${key.shift}, 0))`;
  } catch (error) {
    if (isLockTimeout(error)) throw new PlodLockBusyError();
    throw error;
  }
  await tx.$queryRaw`SELECT set_config('lock_timeout', ${previous}, true)`;
}

function isLockTimeout(error: unknown) {
  const text = error instanceof Error ? `${error.message} ${JSON.stringify((error as { meta?: unknown }).meta ?? {})}` : "";
  return text.includes("55P03") || /lock timeout/i.test(text);
}

/** The oldest plod with this key (other than excludeId), whatever its approval status (a rejected plod is edited, not re-sent). */
export async function findPlodByKey(db: Db, key: PlodKey, excludeId = ""): Promise<ExistingPlod | null> {
  const rows = await db.$queryRaw<ExistingPlod[]>`
    SELECT id, "submittedById", "rigId", "approvalStatus"::text AS "approvalStatus", "fromMeter", "toMeter",
           "workHours", "standbyHours", "rigMoves", "delayHours"
    FROM "DrillReport"
    WHERE "projectId" = ${key.projectId} AND shift = ${key.shift}::"DrillingShift"
      AND "date"::date = ${key.day}::date AND lower(btrim("holeNumber")) = lower(btrim(${key.holeNumber}))
      AND id <> ${excludeId}
    ORDER BY "createdAt" ASC, id ASC
    LIMIT 1`;
  return rows[0] ?? null;
}

/**
 * True when an offline send is the same plod the same person already filed: same account, rig and figures, and the report is
 * still in play (not rejected or a draft). Only then may the phone be told "already received". Anything else is kept on the phone for review.
 */
export function isSameResend(existing: ExistingPlod, sent: Pick<ExistingPlod, "rigId" | "fromMeter" | "toMeter" | "workHours" | "standbyHours" | "rigMoves" | "delayHours"> & { userId: string }) {
  return existing.submittedById === sent.userId && (existing.approvalStatus === "SUBMITTED" || existing.approvalStatus === "APPROVED") &&
    existing.rigId === sent.rigId && existing.fromMeter === sent.fromMeter && existing.toMeter === sent.toMeter &&
    existing.workHours === sent.workHours && existing.standbyHours === sent.standbyHours &&
    existing.rigMoves === sent.rigMoves && existing.delayHours === sent.delayHours;
}

export function samePlodKey(a: PlodKey | null, b: PlodKey | null) {
  return Boolean(a && b && a.projectId === b.projectId && a.day === b.day && a.shift === b.shift &&
    a.holeNumber.toLowerCase() === b.holeNumber.toLowerCase());
}
