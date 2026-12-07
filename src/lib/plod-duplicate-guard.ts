// OP-1: one plod per project + hole + work date (UTC day) + shift. Writers take a transaction-scoped advisory lock on the project + hole
// before they look for an existing plod or check depth continuity, so two syncs cannot both pass those checks. Lock, lookup and the
// unique index use the same normalisation in SQL (lower + btrim, "date"::date), so they agree.
import { Prisma, type DrillingShift, type PrismaClient } from "@prisma/client";

type Db = Prisma.TransactionClient | Pick<PrismaClient, "$queryRaw">;

export const DUPLICATE_PLOD_MESSAGE = "Already logged for this shift. Open it to edit.";
export const PLOD_LOCK_TIMEOUT_MS = 3000;
/** How long to wait for a free connection before giving up with a retryable 503 (Prisma P2028). */
export const PLOD_TX_MAX_WAIT_MS = 2_000;
/** Interactive transaction bound: the 3 s lock wait plus the write must fit (Prisma's 5 s default is tight). */
export const PLOD_TX_TIMEOUT_MS = 8_000;
export const plodTransactionOptions = { maxWait: PLOD_TX_MAX_WAIT_MS, timeout: PLOD_TX_TIMEOUT_MS } as const;
/** Extra waiters on one hole get 503 without taking a pool connection, so a send for another hole can still run (Sentinel P3). */
export const PLOD_MAX_IN_FLIGHT_PER_HOLE = 8;

const inFlightByHole = new Map<string, number>();

function holeFlightKey(hole: PlodHole) {
  return `${hole.projectId}|${hole.holeNumber.trim().toLowerCase()}`;
}

export function isPlodEngineBusyError(error: unknown) {
  return error instanceof Prisma.PrismaClientKnownRequestError && (error.code === "P2028" || error.code === "P2024");
}

/**
 * Runs the create/edit work in a bounded interactive transaction. If this hole already has
 * PLOD_MAX_IN_FLIGHT_PER_HOLE transactions open in this process, throws PlodLockBusyError
 * immediately so the caller can answer 503 without draining the pool.
 */
export async function runPlodTransaction<T>(
  db: PrismaClient,
  hole: PlodHole | null,
  fn: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  const key = hole ? holeFlightKey(hole) : null;
  if (key) {
    const n = inFlightByHole.get(key) ?? 0;
    if (n >= PLOD_MAX_IN_FLIGHT_PER_HOLE) throw new PlodLockBusyError();
    inFlightByHole.set(key, n + 1);
  }
  try {
    return await db.$transaction(fn, plodTransactionOptions);
  } finally {
    if (key) {
      const n = (inFlightByHole.get(key) ?? 1) - 1;
      if (n <= 0) inFlightByHole.delete(key);
      else inFlightByHole.set(key, n);
    }
  }
}


export type PlodKey = { projectId: string; holeNumber: string; day: string; shift: DrillingShift };

export type ExistingPlod = { id: string };

/** Every write to a hole (any day, any shift) takes this lock, so the duplicate check and the depth-continuity check see each other. */
export type PlodHole = { projectId: string; holeNumber: string };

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
 * Waits for the hole's lock until the transaction ends. The lock is per project + hole (normalised like the index), not per shift:
 * a Day and a Night plod sent at the same moment from the same start depth must not both pass the continuity check and bill
 * the same metres twice (Codex astra/high review, H4). Contention stays tiny: one hole has one rig. The wait is bounded (lock_timeout), so a stuck holder gives a retryable 503
 * instead of pinning a connection. The previous lock_timeout is put back once we hold the lock, so later statements in the same
 * transaction (for example the project row lock) behave exactly as before.
 */
export async function lockPlodHole(tx: Prisma.TransactionClient, hole: PlodHole) {
  const [{ previous }] = await tx.$queryRaw<Array<{ previous: string }>>`SELECT current_setting('lock_timeout') AS previous`;
  await tx.$queryRaw`SELECT set_config('lock_timeout', ${`${PLOD_LOCK_TIMEOUT_MS}ms`}, true)`;
  try {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('gf:plod-hole:' || ${hole.projectId} || '|' || lower(btrim(${hole.holeNumber})), 0))`;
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
    SELECT id
    FROM "DrillReport"
    WHERE "projectId" = ${key.projectId} AND shift = ${key.shift}::"DrillingShift"
      AND "date"::date = ${key.day}::date AND lower(btrim("holeNumber")) = lower(btrim(${key.holeNumber}))
      AND id <> ${excludeId}
    ORDER BY "createdAt" ASC, id ASC
    LIMIT 1`;
  return rows[0] ?? null;
}

/**
 * Call inside the transaction that holds the hole lock. Binds this device's offline key to an existing plod only when that is
 * provably the same capture: same account, report still SUBMITTED or APPROVED (row locked so a rejection or edit cannot slip in),
 * and this account already filed it with a byte-identical payload (same hash). Anything else returns false and the caller
 * answers 409, so the phone keeps its copy for review instead of discarding data the server never saved (Codex review H1, H2).
 */
export async function claimIdenticalResend(
  tx: Prisma.TransactionClient, reportId: string, scope: { userId: string; key: string }, payloadHash: string
): Promise<boolean> {
  const [report] = await tx.$queryRaw<Array<{ approvalStatus: string; submittedById: string | null }>>`
    SELECT "approvalStatus"::text AS "approvalStatus", "submittedById" FROM "DrillReport" WHERE id = ${reportId} FOR UPDATE`;
  if (!report || report.submittedById !== scope.userId || !["SUBMITTED", "APPROVED"].includes(report.approvalStatus)) return false;
  const filedIdentically = await tx.offlineDrillingSubmission.findFirst({
    where: { userId: scope.userId, reportId, payloadHash }, select: { key: true }
  });
  if (!filedIdentically) return false;
  await tx.offlineDrillingSubmission.createMany({ data: { ...scope, payloadHash, reportId }, skipDuplicates: true });
  const bound = await tx.offlineDrillingSubmission.findUnique({ where: { userId_key: scope } });
  return bound?.reportId === reportId && bound.payloadHash === payloadHash;
}
