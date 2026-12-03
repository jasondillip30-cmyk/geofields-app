// Login throttle (spec multi-company.md 3.1; M3 ported from release/security-v1 09b165f, re-keyed for
// company codes). DROPPABLE: Jason has not confirmed M3; this file, its table and its call sites are one commit.
//
// LoginThrottle is a global table on purpose (spec 1): attempts are recorded even when the company code is
// unknown, without confirming that a code exists. Keys are SHA-256 hashes; no raw code, email or IP is stored.
// Three keys per attempt, rolling 15-minute windows, a 15-minute lock when a cap is reached:
// - pair:       normalised company code + email + IP, cap 5;
// - code+email: normalised company code + email across IPs, cap 20 (one IP cannot lock an account
//               everywhere with 5 misses; many IPs still cannot keep guessing);
// - ip:         the client IP alone, across all accounts and codes, cap 50 (credential stuffing from one address). It is
//               skipped when no client IP is known (otherwise every header-less request would share one key), and a
//               successful sign-in does NOT clear it (a valid account of the attacker must not reset the count).
// Every miss counts the same (unknown company, unknown or inactive user, wrong password). A correct sign-in
// clears the pair and code+email keys. Expired rows are deleted opportunistically on writes (bounded batch). Callers answer a locked key the same way whether or not the company or user exists.
import { createHash } from "node:crypto";

import { unscopedPrisma } from "@/lib/db/unscoped";

export const LOGIN_THROTTLE = {
  windowMs: 15 * 60 * 1000,
  lockMs: 15 * 60 * 1000,
  maxFailuresPerPair: 5,
  maxFailuresPerCodeEmail: 20,
  maxFailuresPerIp: 50,
  /** Expired rows removed per cleanup run, and the chance (per recorded failure) that a run happens. */
  cleanupBatch: 100,
  cleanupChance: 0.05
} as const;

export const LOGIN_THROTTLED_MESSAGE = "Too many sign-in attempts. Try again later.";

export type LoginThrottleKeys = { pair: string; codeEmail: string; ip: string | null };

/** Lower-cased, trimmed code as typed (malformed codes are keyed too, so they cannot dodge the throttle). */
export function throttleCompanyCode(raw: unknown) {
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

export function loginClientIp(request: Request) {
  const real = request.headers.get("x-real-ip")?.trim();
  if (real) return real;
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || UNKNOWN_IP;
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export const UNKNOWN_IP = "unknown";

export function loginThrottleKeys(input: { companyCode: string; email: string; ip: string }): LoginThrottleKeys {
  const code = input.companyCode.trim().toLowerCase();
  const email = input.email.trim().toLowerCase();
  const ip = input.ip.trim();
  return {
    pair: "p:" + sha256(`v1|${code}|${email}|${ip}`),
    codeEmail: "e:" + sha256(`v1|${code}|${email}`),
    ip: ip && ip !== UNKNOWN_IP && ip !== "-" ? "i:" + sha256(`v1|ip|${ip}`) : null
  };
}

function activeKeys(keys: LoginThrottleKeys) {
  return [keys.pair, keys.codeEmail, ...(keys.ip ? [keys.ip] : [])];
}

/** True when either key is locked right now. */
export async function isLoginThrottled(keys: LoginThrottleKeys) {
  const locked = await unscopedPrisma.loginThrottle.count({
    where: { keyHash: { in: activeKeys(keys) }, lockedUntil: { gt: new Date() } }
  });
  return locked > 0;
}

/** One failed attempt on each key (atomic per key; the database clock decides windows and locks). Prisma
 * DateTime columns are timestamp without time zone holding UTC, so the database time is taken in UTC too. */
export async function recordLoginFailure(keys: LoginThrottleKeys, random: () => number = Math.random) {
  const capped: Array<readonly [string, number]> = [[keys.pair, LOGIN_THROTTLE.maxFailuresPerPair], [keys.codeEmail, LOGIN_THROTTLE.maxFailuresPerCodeEmail]];
  if (keys.ip) capped.push([keys.ip, LOGIN_THROTTLE.maxFailuresPerIp]);
  for (const [keyHash, cap] of capped) {
    await unscopedPrisma.$executeRaw`
      INSERT INTO "LoginThrottle" ("keyHash", "failures", "windowStart", "lockedUntil", "updatedAt")
      VALUES (${keyHash}, 1, (now() AT TIME ZONE 'UTC'), CASE WHEN 1 >= ${cap}::int THEN (now() AT TIME ZONE 'UTC') + ${LOGIN_THROTTLE.lockMs}::double precision * interval '1 millisecond' END, (now() AT TIME ZONE 'UTC'))
      ON CONFLICT ("keyHash") DO UPDATE SET
        "failures" = CASE WHEN "LoginThrottle"."windowStart" <= (now() AT TIME ZONE 'UTC') - ${LOGIN_THROTTLE.windowMs}::double precision * interval '1 millisecond'
          THEN 1 ELSE "LoginThrottle"."failures" + 1 END,
        "windowStart" = CASE WHEN "LoginThrottle"."windowStart" <= (now() AT TIME ZONE 'UTC') - ${LOGIN_THROTTLE.windowMs}::double precision * interval '1 millisecond'
          THEN (now() AT TIME ZONE 'UTC') ELSE "LoginThrottle"."windowStart" END,
        "lockedUntil" = CASE WHEN (CASE WHEN "LoginThrottle"."windowStart" <= (now() AT TIME ZONE 'UTC') - ${LOGIN_THROTTLE.windowMs}::double precision * interval '1 millisecond'
          THEN 1 ELSE "LoginThrottle"."failures" + 1 END) >= ${cap}::int
          THEN (now() AT TIME ZONE 'UTC') + ${LOGIN_THROTTLE.lockMs}::double precision * interval '1 millisecond' ELSE "LoginThrottle"."lockedUntil" END,
        "updatedAt" = (now() AT TIME ZONE 'UTC')`;
  }
  if (random() < LOGIN_THROTTLE.cleanupChance) await purgeExpiredLoginThrottle();
}

/**
 * Deletes expired rows, at most `limit` per call (no cron: recordLoginFailure runs this on a few percent of writes).
 * A row is expired when it was last updated more than a window ago (so its window is over) and holds no live lock.
 * Locked rows and rows touched in the last window stay. Skips rows another writer holds. Returns the number deleted;
 * a failure here never fails a sign-in (it returns 0).
 */
export async function purgeExpiredLoginThrottle(limit: number = LOGIN_THROTTLE.cleanupBatch): Promise<number> {
  try {
    return await unscopedPrisma.$executeRaw`
      DELETE FROM "LoginThrottle" WHERE "keyHash" IN (
        SELECT "keyHash" FROM "LoginThrottle"
        WHERE "updatedAt" < (now() AT TIME ZONE 'UTC') - ${LOGIN_THROTTLE.windowMs}::double precision * interval '1 millisecond'
          AND ("lockedUntil" IS NULL OR "lockedUntil" < (now() AT TIME ZONE 'UTC'))
        ORDER BY "updatedAt" LIMIT ${limit}::int
        FOR UPDATE SKIP LOCKED)`;
  } catch {
    return 0; // housekeeping only; the next failure tries again
  }
}

/** A correct sign-in clears the pair and code+email keys (not the IP key). */
export async function clearLoginThrottle(keys: LoginThrottleKeys) {
  await unscopedPrisma.loginThrottle.deleteMany({ where: { keyHash: { in: [keys.pair, keys.codeEmail] } } });
}
