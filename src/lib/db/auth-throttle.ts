// Permanent attempt throttle (spec multi-company.md 3.1; Sentinel auth-core review must-fix 1). NOT part of the
// droppable M3 login throttle: the second factor must always be rate-limited, or a stolen session cookie could
// brute-force /api/account/2fa/recovery-codes into a lasting 2FA bypass. Own global table (AuthThrottle), so dropping
// LoginThrottle and src/lib/db/login-throttle.ts leaves this working. Keys are SHA-256 hashes, prefixed by type; no
// raw account id, IP or challenge id is stored. Rolling 15-minute windows, a 15-minute lock when a cap is reached.
// - t:  `v2|2fa|accountId`, 5 wrong codes (TOTP and recovery codes share it), across IPs;
// - ti: `v2|2fa|accountId|ip`, 5 (skipped when the IP is unknown; IPv6 is keyed by /64 via throttleIpBucket, F-CC8);
// - tc: the login challenge (`cid`), 5 attempts (login step 2 only);
// - tu: a login challenge that has been used once successfully (single use, Sentinel finding 6).
// Every check reserves its slot first (one locked step), so a parallel burst gets exactly `cap` tries; a correct
// code clears t: and ti:. Callers answer a locked key with the same 429 whatever the account.
import { createHash } from "node:crypto";

import { throttleIpBucket } from "@/lib/db/login-throttle";
import { unscopedPrisma } from "@/lib/db/unscoped";

export const AUTH_THROTTLE = {
  windowMs: 15 * 60 * 1000,
  lockMs: 15 * 60 * 1000,
  maxTwoFactorFailuresPerAccount: 5,
  maxTwoFactorFailuresPerAccountIp: 5,
  maxTwoFactorAttemptsPerChallenge: 5,
  cleanupBatch: 100,
  cleanupChance: 0.05
} as const;

/** Spec 3.1: one 429 message for every locked key. */
export const TOO_MANY_ATTEMPTS_MESSAGE = "Too many attempts. Try again later.";

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
const UNKNOWN_IP = "unknown";

/** Client IP for throttle keys ("unknown" when none: such keys are skipped, not shared). */
export function attemptClientIp(request: Request) {
  const real = request.headers.get("x-real-ip")?.trim();
  if (real) return real;
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || UNKNOWN_IP;
}


type ThrottleRow = { keyHash: string; failures: number; expired: boolean; locked: boolean };

/**
 * Check and count in one short transaction holding row locks on the keys (locked in a fixed order, so concurrent
 * attempts queue instead of deadlocking). Refused (false) when any key is locked or already at its cap in its
 * window (a key that just reached its cap gets its lock now); otherwise every key counts one attempt.
 */
export async function reserveAttempt(caps: Map<string, number>, random: () => number = Math.random): Promise<boolean> {
  const ordered = [...caps.keys()].sort();
  const allowed = await unscopedPrisma.$transaction(async (tx) => {
    for (const keyHash of ordered) {
      await tx.$executeRaw`
        INSERT INTO "AuthThrottle" ("keyHash", "failures", "windowStart", "lockedUntil", "updatedAt")
        VALUES (${keyHash}, 0, (now() AT TIME ZONE 'UTC'), NULL, (now() AT TIME ZONE 'UTC'))
        ON CONFLICT ("keyHash") DO NOTHING`;
    }
    const rows = await tx.$queryRaw<ThrottleRow[]>`
      SELECT "keyHash", "failures",
        "windowStart" <= (now() AT TIME ZONE 'UTC') - ${AUTH_THROTTLE.windowMs}::double precision * interval '1 millisecond' AS "expired",
        COALESCE("lockedUntil" > (now() AT TIME ZONE 'UTC'), false) AS "locked"
      FROM "AuthThrottle" WHERE "keyHash" = ANY(${ordered}::text[])
      ORDER BY "keyHash" FOR UPDATE`;
    const full = rows.filter((r) => !r.expired && r.failures >= (caps.get(r.keyHash) ?? 0));
    if (rows.some((r) => r.locked) || full.length > 0) {
      const lock = full.filter((r) => !r.locked).map((r) => r.keyHash);
      if (lock.length > 0) {
        await tx.$executeRaw`
          UPDATE "AuthThrottle" SET "lockedUntil" = (now() AT TIME ZONE 'UTC') + ${AUTH_THROTTLE.lockMs}::double precision * interval '1 millisecond',
            "updatedAt" = (now() AT TIME ZONE 'UTC')
          WHERE "keyHash" = ANY(${lock}::text[])`;
      }
      return false;
    }
    await tx.$executeRaw`
      UPDATE "AuthThrottle" SET
        "failures" = CASE WHEN "windowStart" <= (now() AT TIME ZONE 'UTC') - ${AUTH_THROTTLE.windowMs}::double precision * interval '1 millisecond' THEN 1 ELSE "failures" + 1 END,
        "windowStart" = CASE WHEN "windowStart" <= (now() AT TIME ZONE 'UTC') - ${AUTH_THROTTLE.windowMs}::double precision * interval '1 millisecond' THEN (now() AT TIME ZONE 'UTC') ELSE "windowStart" END,
        "updatedAt" = (now() AT TIME ZONE 'UTC')
      WHERE "keyHash" = ANY(${ordered}::text[])`;
    return true;
  }, { maxWait: 15_000, timeout: 15_000 });
  if (random() < AUTH_THROTTLE.cleanupChance) await purgeExpiredAuthThrottle();
  return allowed;
}

/** Deletes rows whose window is over and that hold no live lock, at most `limit` per call; never throws. */
export async function purgeExpiredAuthThrottle(limit: number = AUTH_THROTTLE.cleanupBatch): Promise<number> {
  try {
    return await unscopedPrisma.$executeRaw`
      DELETE FROM "AuthThrottle" WHERE "keyHash" IN (
        SELECT "keyHash" FROM "AuthThrottle"
        WHERE "updatedAt" < (now() AT TIME ZONE 'UTC') - ${AUTH_THROTTLE.windowMs}::double precision * interval '1 millisecond'
          AND ("lockedUntil" IS NULL OR "lockedUntil" < (now() AT TIME ZONE 'UTC'))
        ORDER BY "updatedAt" LIMIT ${limit}::int
        FOR UPDATE SKIP LOCKED)`;
  } catch {
    return 0;
  }
}

export type TwoFactorThrottleKeys = { account: string; accountIp: string | null; challenge: string | null };

/** Keys for one second-factor check (spec 3.1 `t:` / `ti:`; `tc:` is the per-challenge attempt cap). */
export function twoFactorThrottleKeys(input: { accountId: string; ip: string; challengeId?: string | null }): TwoFactorThrottleKeys {
  const ip = throttleIpBucket(input.ip);
  return {
    account: "t:" + sha256(`v2|2fa|${input.accountId}`),
    accountIp: ip ? "ti:" + sha256(`v2|2fa|${input.accountId}|${ip}`) : null,
    challenge: input.challengeId ? "tc:" + sha256(`v2|2fa-challenge|${input.challengeId}`) : null
  };
}

/** Reserves a second-factor attempt on t: / ti: (and tc: for a login challenge). False: answer 429. */
export async function reserveTwoFactorAttempt(keys: TwoFactorThrottleKeys, random: () => number = Math.random): Promise<boolean> {
  const caps = new Map<string, number>([[keys.account, AUTH_THROTTLE.maxTwoFactorFailuresPerAccount]]);
  if (keys.accountIp) caps.set(keys.accountIp, AUTH_THROTTLE.maxTwoFactorFailuresPerAccountIp);
  if (keys.challenge) caps.set(keys.challenge, AUTH_THROTTLE.maxTwoFactorAttemptsPerChallenge);
  return reserveAttempt(caps, random);
}

/** A correct code clears the account keys; the challenge key keeps its count until it expires. */
export async function clearTwoFactorThrottle(keys: TwoFactorThrottleKeys) {
  await unscopedPrisma.authThrottle.deleteMany({ where: { keyHash: { in: [keys.account, ...(keys.accountIp ? [keys.accountIp] : [])] } } });
}

/**
 * Single use of a login challenge (Sentinel finding 6): the first successful second factor claims `tu:<cid>` (locked
 * until the challenge has expired); any later use of the same challenge is refused. True when this call claimed it.
 */
export async function consumeTwoFactorChallenge(challengeId: string, ttlMs: number): Promise<boolean> {
  const keyHash = "tu:" + sha256(`v2|2fa-challenge-used|${challengeId}`);
  const inserted = await unscopedPrisma.$executeRaw`
    INSERT INTO "AuthThrottle" ("keyHash", "failures", "windowStart", "lockedUntil", "updatedAt")
    VALUES (${keyHash}, 1, (now() AT TIME ZONE 'UTC'), (now() AT TIME ZONE 'UTC') + ${ttlMs}::double precision * interval '1 millisecond', (now() AT TIME ZONE 'UTC'))
    ON CONFLICT ("keyHash") DO NOTHING`;
  return inserted === 1;
}
