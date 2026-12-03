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
// clears the pair and code+email keys. Expired rows are deleted opportunistically on writes (bounded batch).
// The check and the count are one locked step (reserveLoginAttempt), so a parallel burst gets exactly `cap` tries. Callers answer a locked key the same way whether or not the company or user exists.
//
// Second factor (spec 3.1 `t:` / `ti:`, same table, same locked step, same 429 message): every authenticator or
// recovery-code check (login step 2, enrol confirm, regenerate, disable) reserves a slot on
// - t:  the account, across IPs, cap 5 (TOTP and recovery codes share it);
// - ti: the account + client IP, cap 5 (skipped when the IP is unknown);
// - tc: the login challenge token (its `cid`), cap 5 attempts, login step 2 only.
// A correct code clears t: and ti: (tc: dies with its 5-minute challenge and is purged like any expired row).
import { createHash } from "node:crypto";

import { unscopedPrisma } from "@/lib/db/unscoped";

export const LOGIN_THROTTLE = {
  windowMs: 15 * 60 * 1000,
  lockMs: 15 * 60 * 1000,
  maxFailuresPerPair: 5,
  maxFailuresPerCodeEmail: 20,
  maxFailuresPerIp: 50,
  /** Second factor (t:, ti:, tc:): wrong codes per account, per account + IP, attempts per login challenge. */
  maxTwoFactorFailuresPerAccount: 5,
  maxTwoFactorFailuresPerAccountIp: 5,
  maxTwoFactorAttemptsPerChallenge: 5,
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

/** True when any key is locked right now (read-only; the login route uses reserveLoginAttempt). */
export async function isLoginThrottled(keys: LoginThrottleKeys) {
  const locked = await unscopedPrisma.loginThrottle.count({
    where: { keyHash: { in: activeKeys(keys) }, lockedUntil: { gt: new Date() } }
  });
  return locked > 0;
}

type ThrottleRow = { keyHash: string; failures: number; expired: boolean; locked: boolean };

/**
 * Check and count in one step (Scout P2 F6: checking first and recording after the password compare let a parallel
 * burst through). Before any password work, in one short transaction holding row locks on the attempt's keys
 * (locked in a fixed order, so concurrent attempts queue instead of deadlocking):
 * - if any key is locked, or already has `cap` attempts in its window, the attempt is refused; a key that just
 *   reached its cap gets its 15-minute lock now; nothing is counted;
 * - otherwise every key counts one attempt and the caller may check the password.
 * Every attempt counts the same whatever its outcome; a correct sign-in then gives its slot back (see
 * clearLoginThrottle), so only misses stay counted. Exactly `cap` attempts per window get through, even in a burst.
 */
export async function reserveLoginAttempt(keys: LoginThrottleKeys, random: () => number = Math.random): Promise<boolean> {
  const caps = new Map<string, number>([[keys.pair, LOGIN_THROTTLE.maxFailuresPerPair], [keys.codeEmail, LOGIN_THROTTLE.maxFailuresPerCodeEmail]]);
  if (keys.ip) caps.set(keys.ip, LOGIN_THROTTLE.maxFailuresPerIp);
  return reserveThrottleSlots(caps, random);
}

export type TwoFactorThrottleKeys = { account: string; accountIp: string | null; challenge: string | null };

/** Keys for one second-factor check (spec 3.1 `t:` / `ti:`; `tc:` is the per-challenge attempt cap). */
export function twoFactorThrottleKeys(input: { accountId: string; ip: string; challengeId?: string | null }): TwoFactorThrottleKeys {
  const ip = input.ip.trim();
  return {
    account: "t:" + sha256(`v2|2fa|${input.accountId}`),
    accountIp: ip && ip !== UNKNOWN_IP && ip !== "-" ? "ti:" + sha256(`v2|2fa|${input.accountId}|${ip}`) : null,
    challenge: input.challengeId ? "tc:" + sha256(`v2|2fa-challenge|${input.challengeId}`) : null
  };
}

/** Same locked check-and-count as reserveLoginAttempt, on the second-factor keys. False: answer 429. */
export async function reserveTwoFactorAttempt(keys: TwoFactorThrottleKeys, random: () => number = Math.random): Promise<boolean> {
  const caps = new Map<string, number>([[keys.account, LOGIN_THROTTLE.maxTwoFactorFailuresPerAccount]]);
  if (keys.accountIp) caps.set(keys.accountIp, LOGIN_THROTTLE.maxTwoFactorFailuresPerAccountIp);
  if (keys.challenge) caps.set(keys.challenge, LOGIN_THROTTLE.maxTwoFactorAttemptsPerChallenge);
  return reserveThrottleSlots(caps, random);
}

/** A correct code clears the account keys; the challenge key keeps its count until it expires. */
export async function clearTwoFactorThrottle(keys: TwoFactorThrottleKeys) {
  await unscopedPrisma.loginThrottle.deleteMany({ where: { keyHash: { in: [keys.account, ...(keys.accountIp ? [keys.accountIp] : [])] } } });
}

async function reserveThrottleSlots(caps: Map<string, number>, random: () => number): Promise<boolean> {
  const ordered = [...caps.keys()].sort();
  const allowed = await unscopedPrisma.$transaction(async (tx) => {
    for (const keyHash of ordered) {
      await tx.$executeRaw`
        INSERT INTO "LoginThrottle" ("keyHash", "failures", "windowStart", "lockedUntil", "updatedAt")
        VALUES (${keyHash}, 0, (now() AT TIME ZONE 'UTC'), NULL, (now() AT TIME ZONE 'UTC'))
        ON CONFLICT ("keyHash") DO NOTHING`;
    }
    const rows = await tx.$queryRaw<ThrottleRow[]>`
      SELECT "keyHash", "failures",
        "windowStart" <= (now() AT TIME ZONE 'UTC') - ${LOGIN_THROTTLE.windowMs}::double precision * interval '1 millisecond' AS "expired",
        COALESCE("lockedUntil" > (now() AT TIME ZONE 'UTC'), false) AS "locked"
      FROM "LoginThrottle" WHERE "keyHash" = ANY(${ordered}::text[])
      ORDER BY "keyHash" FOR UPDATE`;
    const full = rows.filter((r) => !r.expired && r.failures >= (caps.get(r.keyHash) ?? 0));
    if (rows.some((r) => r.locked) || full.length > 0) {
      const lock = full.filter((r) => !r.locked).map((r) => r.keyHash);
      if (lock.length > 0) {
        await tx.$executeRaw`
          UPDATE "LoginThrottle" SET "lockedUntil" = (now() AT TIME ZONE 'UTC') + ${LOGIN_THROTTLE.lockMs}::double precision * interval '1 millisecond',
            "updatedAt" = (now() AT TIME ZONE 'UTC')
          WHERE "keyHash" = ANY(${lock}::text[])`;
      }
      return false;
    }
    await tx.$executeRaw`
      UPDATE "LoginThrottle" SET
        "failures" = CASE WHEN "windowStart" <= (now() AT TIME ZONE 'UTC') - ${LOGIN_THROTTLE.windowMs}::double precision * interval '1 millisecond' THEN 1 ELSE "failures" + 1 END,
        "windowStart" = CASE WHEN "windowStart" <= (now() AT TIME ZONE 'UTC') - ${LOGIN_THROTTLE.windowMs}::double precision * interval '1 millisecond' THEN (now() AT TIME ZONE 'UTC') ELSE "windowStart" END,
        "updatedAt" = (now() AT TIME ZONE 'UTC')
      WHERE "keyHash" = ANY(${ordered}::text[])`;
    return true;
  }, { maxWait: 15_000, timeout: 15_000 });
  if (random() < LOGIN_THROTTLE.cleanupChance) await purgeExpiredLoginThrottle();
  return allowed;
}

/**
 * Deletes expired rows, at most `limit` per call (no cron: reserveLoginAttempt runs this on a few percent of attempts).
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

/**
 * A correct sign-in clears the pair and code+email keys, and gives back the slot it reserved on the IP key (the IP
 * count is not cleared: an attacker's own valid account must not reset it).
 */
export async function clearLoginThrottle(keys: LoginThrottleKeys) {
  await unscopedPrisma.loginThrottle.deleteMany({ where: { keyHash: { in: [keys.pair, keys.codeEmail] } } });
  if (keys.ip) {
    await unscopedPrisma.loginThrottle.updateMany({ where: { keyHash: keys.ip, failures: { gt: 0 } }, data: { failures: { decrement: 1 } } });
  }
}
