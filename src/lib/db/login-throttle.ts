// Login throttle (spec multi-company.md 3.1; M3 ported from release/security-v1 09b165f). DROPPABLE: Jason has not
// confirmed M3; this file, its table and its call sites drop with the DROPPABLE-THROTTLE commits.
//
// LoginThrottle is a global table on purpose (spec 1): attempts are recorded even when the email is unknown, without
// confirming that an account exists. Keys are SHA-256 hashes; no raw email or IP is stored. Spec 3.1 login is
// email + password on the personal Account (no company code), so the keys are v2 (email-based; v1 keyed the code too).
// Three keys per attempt, rolling 15-minute windows, a 15-minute lock when a cap is reached:
// - pair:  normalised email + IP, cap 5;
// - email: normalised email across IPs, cap 20 (one IP cannot lock an account everywhere with 5 misses; many IPs
//          still cannot keep guessing);
// - ip:    the client IP alone, across all accounts, cap 50 (credential stuffing from one address). It is
//          skipped when no client IP is known (otherwise every header-less request would share one key), and a
//          successful sign-in does NOT clear it (a valid account of the attacker must not reset the count).
// Every miss counts the same (unknown, disabled or Google-only account, wrong password). A correct sign-in
// clears the pair and email keys. Expired rows are deleted opportunistically on writes (bounded batch).
// The check and the count are one locked step (reserveLoginAttempt), so a parallel burst gets exactly `cap` tries. Callers answer a locked key the same way whether or not the company or user exists.
import { createHash } from "node:crypto";
import { isIPv4, isIPv6 } from "node:net";

import { unscopedPrisma } from "@/lib/db/unscoped";

export const LOGIN_THROTTLE = {
  windowMs: 15 * 60 * 1000,
  lockMs: 15 * 60 * 1000,
  maxFailuresPerPair: 5,
  maxFailuresPerEmail: 20,
  maxFailuresPerIp: 50,
  /** Expired rows removed per cleanup run, and the chance (per recorded failure) that a run happens. */
  cleanupBatch: 100,
  cleanupChance: 0.05
} as const;

export const LOGIN_THROTTLED_MESSAGE = "Too many attempts. Try again later."; // spec 3.1

export type LoginThrottleKeys = { pair: string; email: string; ip: string | null };

export function loginClientIp(request: Request) {
  // Prefer x-real-ip (set by a trusted proxy such as Vercel). The leftmost x-forwarded-for hop is only
  // safe when that proxy overwrites the header; a client can otherwise spoof it and rotate IP buckets.
  const real = request.headers.get("x-real-ip")?.trim();
  if (real) return real;
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || UNKNOWN_IP;
}

const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export const UNKNOWN_IP = "unknown";

/**
 * Material used in every IP throttle key. IPv4 (and IPv4-mapped IPv6) stays the address, so existing IPv4
 * keys are unchanged. IPv6 is keyed by its /64 prefix so rotating addresses in one network cannot bypass a
 * cap (Sentinel S1). Blank, "unknown" and "-" return null (no IP bucket). Malformed values share one
 * "invalid" bucket so junk cannot be rotated to skip the cap.
 */
export function throttleIpBucket(raw: string | null | undefined): string | null {
  if (raw == null) return null;
  const ip = stripZone(raw.trim());
  if (!ip || ip === UNKNOWN_IP || ip === "-") return null;
  const v4 = ipv4FromMaybeMapped(ip);
  if (v4) return v4;
  if (isIPv6(ip)) {
    const prefix = ipv6Prefix64(ip);
    return prefix ?? "invalid";
  }
  return "invalid";
}

function stripZone(ip: string): string {
  const cut = ip.indexOf("%");
  return cut === -1 ? ip : ip.slice(0, cut);
}

function badIpv6Group(g: string): boolean {
  return !g || g.length > 4 || !/^[0-9a-f]+$/.test(g);
}

/** Eight lowercase 4-digit groups, or null if the address cannot be expanded. */
function expandIPv6(ip: string): string[] | null {
  const bare = stripZone(ip).toLowerCase();
  let head = bare;
  let mapped: string[] = [];
  const mixed = bare.match(/^(.+):((?:\d{1,3}\.){3}\d{1,3})$/);
  if (mixed) {
    if (!isIPv4(mixed[2])) return null;
    const [a, b, c, d] = mixed[2].split(".").map(Number);
    head = mixed[1];
    mapped = [((a << 8) | b).toString(16), ((c << 8) | d).toString(16)];
  }
  const compact = head.includes("::");
  let left: string[];
  let right: string[];
  if (compact) {
    if (head.indexOf("::") !== head.lastIndexOf("::")) return null;
    const [h, t] = head.split("::");
    left = h ? h.split(":") : [];
    right = t ? t.split(":") : [];
  } else {
    left = head ? head.split(":") : [];
    right = [];
  }
  if (mapped.length) right.push(...mapped);
  if (left.some(badIpv6Group) || right.some(badIpv6Group)) return null;
  const missing = 8 - left.length - right.length;
  if (compact) {
    if (missing < 0) return null;
    if (missing === 0) return null;
  } else if (missing !== 0) return null;
  const groups = [...left, ...Array(missing).fill("0"), ...right];
  if (groups.length !== 8) return null;
  return groups.map((g) => g.padStart(4, "0"));
}

function ipv4FromMaybeMapped(ip: string): string | null {
  if (isIPv4(ip)) return ip;
  const groups = isIPv6(ip) ? expandIPv6(ip) : null;
  if (!groups) return null;
  if (groups.slice(0, 5).some((g) => g !== "0000") || groups[5] !== "ffff") return null;
  const a = parseInt(groups[6], 16);
  const b = parseInt(groups[7], 16);
  return `${(a >> 8) & 255}.${a & 255}.${(b >> 8) & 255}.${b & 255}`;
}

function ipv6Prefix64(ip: string): string | null {
  const groups = expandIPv6(ip);
  if (!groups) return null;
  return `${groups[0]}:${groups[1]}:${groups[2]}:${groups[3]}::/64`;
}


/** Email as typed, trimmed and lower-cased (malformed emails are keyed too, so they cannot dodge the throttle). */
export function loginThrottleKeys(input: { email: string; ip: string }): LoginThrottleKeys {
  const email = input.email.trim().toLowerCase();
  const bucket = throttleIpBucket(input.ip);
  const pairIp = bucket ?? input.ip.trim();
  return {
    pair: "p:" + sha256(`v2|${email}|${pairIp}`),
    email: "e:" + sha256(`v2|${email}`),
    ip: bucket ? "i:" + sha256(`v1|ip|${bucket}`) : null
  };
}

function activeKeys(keys: LoginThrottleKeys) {
  return [keys.pair, keys.email, ...(keys.ip ? [keys.ip] : [])];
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
  const caps = new Map<string, number>([[keys.pair, LOGIN_THROTTLE.maxFailuresPerPair], [keys.email, LOGIN_THROTTLE.maxFailuresPerEmail]]);
  if (keys.ip) caps.set(keys.ip, LOGIN_THROTTLE.maxFailuresPerIp);
  return reserveThrottleKeys(caps, LOGIN_THROTTLE.windowMs, LOGIN_THROTTLE.lockMs, random);
}

/** The locked check-and-count step behind reserveLoginAttempt, for any keys, caps and window. */
async function reserveThrottleKeys(caps: Map<string, number>, windowMs: number, lockMs: number, random: () => number): Promise<boolean> {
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
        "windowStart" <= (now() AT TIME ZONE 'UTC') - ${windowMs}::double precision * interval '1 millisecond' AS "expired",
        COALESCE("lockedUntil" > (now() AT TIME ZONE 'UTC'), false) AS "locked"
      FROM "LoginThrottle" WHERE "keyHash" = ANY(${ordered}::text[])
      ORDER BY "keyHash" FOR UPDATE`;
    const full = rows.filter((r) => !r.expired && r.failures >= (caps.get(r.keyHash) ?? 0));
    if (rows.some((r) => r.locked) || full.length > 0) {
      const lock = full.filter((r) => !r.locked).map((r) => r.keyHash);
      if (lock.length > 0) {
        await tx.$executeRaw`
          UPDATE "LoginThrottle" SET "lockedUntil" = (now() AT TIME ZONE 'UTC') + ${lockMs}::double precision * interval '1 millisecond',
            "updatedAt" = (now() AT TIME ZONE 'UTC')
          WHERE "keyHash" = ANY(${lock}::text[])`;
      }
      return false;
    }
    await tx.$executeRaw`
      UPDATE "LoginThrottle" SET
        "failures" = CASE WHEN "windowStart" <= (now() AT TIME ZONE 'UTC') - ${windowMs}::double precision * interval '1 millisecond' THEN 1 ELSE "failures" + 1 END,
        "windowStart" = CASE WHEN "windowStart" <= (now() AT TIME ZONE 'UTC') - ${windowMs}::double precision * interval '1 millisecond' THEN (now() AT TIME ZONE 'UTC') ELSE "windowStart" END,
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
 * Locked rows and rows touched in the last window stay. Send and signup keys (`s%`, 1 h, including `s:`/`si:`,
 * `sr:`/`sri:`, and the split invite/join signup prefixes `sie:`/`sit:`/`sii:` and `sje:`/`sjt:`/`sji:`) and
 * invite-send keys (`ia:`, 1 h; `ic:`, 1 d) and company-create keys (`cc:`/`cci:`, 1 d) keep their longer windows, the same way, so a count just under the
 * cap is not reset at 15 minutes (Sentinel B2-04 gap). Skips rows another writer holds. Returns the number
 * deleted; a failure here never fails a sign-in (it returns 0).
 */
export async function purgeExpiredLoginThrottle(limit: number = LOGIN_THROTTLE.cleanupBatch): Promise<number> {
  try {
    return await unscopedPrisma.$executeRaw`
      DELETE FROM "LoginThrottle" WHERE "keyHash" IN (
        SELECT "keyHash" FROM "LoginThrottle"
        WHERE "updatedAt" < (now() AT TIME ZONE 'UTC') - ${LOGIN_THROTTLE.windowMs}::double precision * interval '1 millisecond'
          AND ("keyHash" NOT LIKE 's%' OR "updatedAt" < (now() AT TIME ZONE 'UTC') - ${SEND_THROTTLE.windowMs}::double precision * interval '1 millisecond')
          AND ("keyHash" NOT LIKE 'ia:%' OR "updatedAt" < (now() AT TIME ZONE 'UTC') - ${INVITE_SEND_THROTTLE.actorWindowMs}::double precision * interval '1 millisecond')
          AND ("keyHash" NOT LIKE 'ic:%' OR "updatedAt" < (now() AT TIME ZONE 'UTC') - ${INVITE_SEND_THROTTLE.companyWindowMs}::double precision * interval '1 millisecond')
          AND ("keyHash" NOT LIKE 'cc%' OR "updatedAt" < (now() AT TIME ZONE 'UTC') - ${COMPANY_CREATE_THROTTLE.windowMs}::double precision * interval '1 millisecond')
          AND ("lockedUntil" IS NULL OR "lockedUntil" < (now() AT TIME ZONE 'UTC'))
        ORDER BY "updatedAt" LIMIT ${limit}::int
        FOR UPDATE SKIP LOCKED)`;
  } catch {
    return 0; // housekeeping only; the next failure tries again
  }
}

/**
 * A correct sign-in clears the pair and email keys, and gives back the slot it reserved on the IP key (the IP
 * count is not cleared: an attacker's own valid account must not reset it).
 */
export async function clearLoginThrottle(keys: LoginThrottleKeys) {
  await unscopedPrisma.loginThrottle.deleteMany({ where: { keyHash: { in: [keys.pair, keys.email] } } });
  if (keys.ip) {
    await unscopedPrisma.loginThrottle.updateMany({ where: { keyHash: keys.ip, failures: { gt: 0 } }, data: { failures: { decrement: 1 } } });
  }
}

/**
 * Email sends (spec 3.1, `s:` / `si:` keys; DROPPABLE-THROTTLE): at most 5 verification / resend mails per address
 * and 10 per client IP per hour, counted on every request that would send (never cleared). The caller answers the
 * same 202 either way and still pays the same bcrypt work, so a refused send looks like any other. Signup itself
 * no longer uses these keys (see INVITE_SIGNUP_THROTTLE and JOIN_SIGNUP_THROTTLE).
 */
export const SEND_THROTTLE = { windowMs: 60 * 60 * 1000, lockMs: 60 * 60 * 1000, maxPerEmail: 5, maxPerIp: 10 } as const;

export type SendThrottleKeys = { email: string; ip: string | null };

export function sendThrottleKeys(input: { email: string; ip: string }): SendThrottleKeys {
  const email = input.email.trim().toLowerCase();
  const ip = throttleIpBucket(input.ip);
  return {
    email: "s:" + sha256(`v2|send|${email}`),
    ip: ip ? "si:" + sha256(`v2|send-ip|${ip}`) : null
  };
}

export async function reserveSendAttempt(keys: SendThrottleKeys, random: () => number = Math.random): Promise<boolean> {
  const caps = new Map<string, number>([[keys.email, SEND_THROTTLE.maxPerEmail]]);
  if (keys.ip) caps.set(keys.ip, SEND_THROTTLE.maxPerIp);
  return reserveThrottleKeys(caps, SEND_THROTTLE.windowMs, SEND_THROTTLE.lockMs, random);
}

/**
 * Signup throttles (DROPPABLE-THROTTLE; Sentinel Wave 1 re-check should-fix). Invite and join never share a
 * counter: prefixes and key material are distinct, and tokens are stored only as SHA-256 (never the raw token).
 * Invite (a token already bound to one email): 5 per email, 10 per invite token, 60 per IP, per hour.
 * Join (a shared link): 5 per email, 40 per join token, 30 per IP, per hour.
 */
export const INVITE_SIGNUP_THROTTLE = { windowMs: 60 * 60 * 1000, lockMs: 60 * 60 * 1000, maxPerEmail: 5, maxPerToken: 10, maxPerIp: 60 } as const;
export const JOIN_SIGNUP_THROTTLE = { windowMs: 60 * 60 * 1000, lockMs: 60 * 60 * 1000, maxPerEmail: 5, maxPerToken: 40, maxPerIp: 30 } as const;
export const JOIN_SIGNUP_THROTTLED_MESSAGE = "Too many sign-ups from this network. Try again in an hour or ask your Admin for an invite link.";

export type SignupThrottleKeys = { email: string; token: string | null; ip: string | null };

function hashedSignupToken(token: unknown) {
  return typeof token === "string" && token.length > 0 ? sha256(token) : null;
}

export function inviteSignupThrottleKeys(input: { email: string; token: unknown; ip: string }): SignupThrottleKeys {
  const email = input.email.trim().toLowerCase();
  const tokenHash = hashedSignupToken(input.token);
  const ip = throttleIpBucket(input.ip);
  return {
    email: "sie:" + sha256(`v2|signup-invite-email|${email}`),
    token: tokenHash ? "sit:" + sha256(`v2|signup-invite-token|${tokenHash}`) : null,
    ip: ip ? "sii:" + sha256(`v2|signup-invite-ip|${ip}`) : null
  };
}

export function joinSignupThrottleKeys(input: { email: string; token: unknown; ip: string }): SignupThrottleKeys {
  const email = input.email.trim().toLowerCase();
  const tokenHash = hashedSignupToken(input.token);
  const ip = throttleIpBucket(input.ip);
  return {
    email: "sje:" + sha256(`v2|signup-join-email|${email}`),
    token: tokenHash ? "sjt:" + sha256(`v2|signup-join-token|${tokenHash}`) : null,
    ip: ip ? "sji:" + sha256(`v2|signup-join-ip|${ip}`) : null
  };
}

export async function reserveInviteSignupAttempt(keys: SignupThrottleKeys, random: () => number = Math.random): Promise<boolean> {
  const caps = new Map<string, number>([[keys.email, INVITE_SIGNUP_THROTTLE.maxPerEmail]]);
  if (keys.token) caps.set(keys.token, INVITE_SIGNUP_THROTTLE.maxPerToken);
  if (keys.ip) caps.set(keys.ip, INVITE_SIGNUP_THROTTLE.maxPerIp);
  return reserveThrottleKeys(caps, INVITE_SIGNUP_THROTTLE.windowMs, INVITE_SIGNUP_THROTTLE.lockMs, random);
}

export async function reserveJoinSignupAttempt(keys: SignupThrottleKeys, random: () => number = Math.random): Promise<boolean> {
  const caps = new Map<string, number>([[keys.email, JOIN_SIGNUP_THROTTLE.maxPerEmail]]);
  if (keys.token) caps.set(keys.token, JOIN_SIGNUP_THROTTLE.maxPerToken);
  if (keys.ip) caps.set(keys.ip, JOIN_SIGNUP_THROTTLE.maxPerIp);
  return reserveThrottleKeys(caps, JOIN_SIGNUP_THROTTLE.windowMs, JOIN_SIGNUP_THROTTLE.lockMs, random);
}


/**
 * Password reset sends get their own bucket (`sr:` / `sri:`, Sentinel B2-07): the same caps and 1 h window as
 * SEND_THROTTLE, but signup or verification spam against an address (or from a shared IP) can no longer use up
 * the owner's reset mail. Purged with the other `s%` keys.
 */
export function resetSendThrottleKeys(input: { email: string; ip: string }): SendThrottleKeys {
  const email = input.email.trim().toLowerCase();
  const ip = throttleIpBucket(input.ip);
  return {
    email: "sr:" + sha256(`v2|reset-send|${email}`),
    ip: ip ? "sri:" + sha256(`v2|reset-send-ip|${ip}`) : null
  };
}

export async function reserveResetSendAttempt(keys: SendThrottleKeys, random: () => number = Math.random): Promise<boolean> {
  return reserveSendAttempt(keys, random);
}

/**
 * Email verification guesses (spec 3.1, `vc:` / `vi:` keys; DROPPABLE-THROTTLE), on top of the 5 tries per code row:
 * at most 5 code attempts per account (or per typed address when it has no account, so the answer is the same)
 * across rows, and 20 per client IP, per 15 minutes. A right code clears the account key; the IP key stays.
 */
export const VERIFY_THROTTLE = { windowMs: 15 * 60 * 1000, lockMs: 15 * 60 * 1000, maxPerAccount: 5, maxPerIp: 20 } as const;

export type VerifyThrottleKeys = { subject: string | null; ip: string | null };

export function verifyThrottleKeys(input: { accountId?: string | null; email?: unknown; ip: string }): VerifyThrottleKeys {
  const typed = typeof input.email === "string" ? input.email.trim().toLowerCase() : "";
  const subject = input.accountId ? `acct|${input.accountId}` : typed ? `email|${typed}` : null;
  const ip = throttleIpBucket(input.ip);
  return {
    subject: subject ? "vc:" + sha256(`v2|${subject}`) : null,
    ip: ip ? "vi:" + sha256(`v2|verify-ip|${ip}`) : null
  };
}

export async function reserveVerifyAttempt(keys: VerifyThrottleKeys, random: () => number = Math.random): Promise<boolean> {
  const caps = new Map<string, number>();
  if (keys.subject) caps.set(keys.subject, VERIFY_THROTTLE.maxPerAccount);
  if (keys.ip) caps.set(keys.ip, VERIFY_THROTTLE.maxPerIp);
  if (caps.size === 0) return true;
  return reserveThrottleKeys(caps, VERIFY_THROTTLE.windowMs, VERIFY_THROTTLE.lockMs, random);
}

export async function clearVerifyThrottle(keys: VerifyThrottleKeys) {
  if (keys.subject) await unscopedPrisma.loginThrottle.deleteMany({ where: { keyHash: keys.subject } });
}

/**
 * Invite and join-link accepts (spec 3.1 `n:` keys; DROPPABLE-THROTTLE): at most 100 failed attempts per client IP and
 * 10 per token (by its SHA-256) per 15 minutes. Every attempt is reserved before the token is read; a successful
 * accept gives its reservation back (releaseInviteAttempt, Sentinel S2 / Scout F3: the 11th crew member on one join
 * link was refused), so only failures stay counted. Over the cap: the same 429 whatever the token. (More than 10
 * accepts in flight on one link at the same instant can still meet the cap; each is released once it succeeds.)
 * The IP cap is 100, not 20 (Sentinel B2-06): a crew joining from one site or office NAT with one join link must not
 * lock itself out; guessing a 256-bit token is not what this key protects against, the per-token key stays at 10.
 */
export const INVITE_THROTTLE = { windowMs: 15 * 60 * 1000, lockMs: 15 * 60 * 1000, maxPerIp: 100, maxPerToken: 10 } as const;

export type InviteThrottleKeys = { token: string | null; ip: string | null };

export function inviteThrottleKeys(input: { token: unknown; ip: string }): InviteThrottleKeys {
  const token = typeof input.token === "string" && input.token.length > 0 ? input.token : null;
  const ip = throttleIpBucket(input.ip);
  return {
    token: token ? "n:" + sha256(`v2|invite|${sha256(token)}`) : null,
    ip: ip ? "ni:" + sha256(`v2|invite|${ip}`) : null
  };
}

export async function reserveInviteAttempt(keys: InviteThrottleKeys, random: () => number = Math.random): Promise<boolean> {
  const caps = new Map<string, number>();
  if (keys.token) caps.set(keys.token, INVITE_THROTTLE.maxPerToken);
  if (keys.ip) caps.set(keys.ip, INVITE_THROTTLE.maxPerIp);
  if (caps.size === 0) return true;
  return reserveThrottleKeys(caps, INVITE_THROTTLE.windowMs, INVITE_THROTTLE.lockMs, random);
}

/**
 * A successful accept: gives back the attempt reserveInviteAttempt counted (never below 0; a live lock stays).
 * Scout block-4 F6: the rows are locked in keyHash order inside a transaction, the same order reserveThrottleKeys
 * uses, so a release and a concurrent reserve on the same token and IP rows can no longer deadlock (40P01 answered
 * 500 to a crew joining from one shared IP). The release is best effort: one retry, then it gives up quietly (the
 * join has already succeeded; at worst one attempt stays counted until the window ends).
 */
export async function releaseInviteAttempt(keys: InviteThrottleKeys): Promise<void> {
  const held = [keys.token, keys.ip].filter((key): key is string => Boolean(key)).sort();
  if (held.length === 0) return;
  for (let attempt = 1; ; attempt += 1) {
    try {
      await unscopedPrisma.$transaction(async (tx) => {
        await tx.$queryRaw`SELECT "keyHash" FROM "LoginThrottle" WHERE "keyHash" = ANY(${held}::text[]) ORDER BY "keyHash" FOR UPDATE`;
        await tx.$executeRaw`
          UPDATE "LoginThrottle" SET "failures" = GREATEST("failures" - 1, 0), "updatedAt" = (now() AT TIME ZONE 'UTC')
          WHERE "keyHash" = ANY(${held}::text[]) AND "failures" > 0
            AND NOT COALESCE("lockedUntil" > (now() AT TIME ZONE 'UTC'), false)`;
      }, { maxWait: 15_000, timeout: 15_000 });
      return;
    } catch (error) {
      if (attempt >= 2) {
        const code = (error as { code?: unknown })?.code;
        console.warn("[invite-throttle] release skipped", typeof code === "string" ? code : "error");
        return;
      }
    }
  }
}

// Invite sends (Sentinel B2-04; DROPPABLE-THROTTLE): per inviting member 20 per hour and per company 100 per day,
// so one account cannot mail-bomb addresses or burn the shared mail quota that reset and verification mail need.
export const INVITE_SEND_THROTTLE = { actorWindowMs: 60 * 60 * 1000, maxPerActor: 20, companyWindowMs: 24 * 60 * 60 * 1000, maxPerCompany: 100 } as const;
export const INVITE_SEND_THROTTLED_MESSAGE = "Too many invites sent. Try again later.";

export function inviteSendThrottleKeys(input: { companyId: string; actorId: string }) {
  return {
    actor: "ia:" + sha256(`v2|invite-send|actor|${input.companyId}|${input.actorId}`),
    company: "ic:" + sha256(`v2|invite-send|company|${input.companyId}`)
  };
}

/** true = this invite may be sent (and is counted); false = over a cap, send nothing. */
export async function reserveInviteSend(keys: { actor: string; company: string }, random: () => number = Math.random): Promise<boolean> {
  const { actorWindowMs, maxPerActor, companyWindowMs, maxPerCompany } = INVITE_SEND_THROTTLE;
  if (!(await reserveThrottleKeys(new Map([[keys.actor, maxPerActor]]), actorWindowMs, actorWindowMs, random))) return false;
  return reserveThrottleKeys(new Map([[keys.company, maxPerCompany]]), companyWindowMs, companyWindowMs, random);
}

// Self-serve company creation (post-launch item 3; DROPPABLE-THROTTLE like the rest of this file): per account 3
// companies per day and per client IP 10 per day (coherence review 5 Dec: IP rate limit as a compensating control
// while there is no RLS). Same locked check-and-count step as login; keys are hashes only.
export const COMPANY_CREATE_THROTTLE = { windowMs: 24 * 60 * 60 * 1000, maxPerAccount: 3, maxPerIp: 10 } as const;
export const COMPANY_CREATE_THROTTLED_MESSAGE = "You have created the most companies allowed for today. Try again tomorrow.";

export function companyCreateThrottleKeys(input: { accountId: string; ip: string | null | undefined }) {
  const ip = throttleIpBucket(input.ip);
  return {
    account: "cc:" + sha256(`v2|company-create|account|${input.accountId}`),
    ip: ip ? "cci:" + sha256(`v2|company-create|ip|${ip}`) : null
  };
}

/** true = this creation may go ahead (and is counted); false = over a cap, create nothing. */
export async function reserveCompanyCreate(keys: { account: string; ip: string | null }, random: () => number = Math.random): Promise<boolean> {
  const caps = new Map<string, number>([[keys.account, COMPANY_CREATE_THROTTLE.maxPerAccount]]);
  if (keys.ip) caps.set(keys.ip, COMPANY_CREATE_THROTTLE.maxPerIp);
  return reserveThrottleKeys(caps, COMPANY_CREATE_THROTTLE.windowMs, COMPANY_CREATE_THROTTLE.windowMs, random);
}

export const INVOICE_REQUEST_THROTTLE = { windowMs: 15 * 60 * 1000, maxPerCompany: 5, maxPerIp: 10 } as const;
export const INVOICE_REQUEST_THROTTLED_MESSAGE = "Too many invoice requests. Try again later.";

export function invoiceRequestThrottleKeys(input: { companyId: string; ip: string | null | undefined }) {
  const ip = throttleIpBucket(input.ip);
  return {
    company: "ir:" + sha256(`v2|invoice-request|company|${input.companyId}`),
    ip: ip ? "iri:" + sha256(`v2|invoice-request|ip|${ip}`) : null
  };
}

export async function reserveInvoiceRequest(keys: { company: string; ip: string | null }, random: () => number = Math.random): Promise<boolean> {
  const caps = new Map<string, number>([[keys.company, INVOICE_REQUEST_THROTTLE.maxPerCompany]]);
  if (keys.ip) caps.set(keys.ip, INVOICE_REQUEST_THROTTLE.maxPerIp);
  return reserveThrottleKeys(caps, INVOICE_REQUEST_THROTTLE.windowMs, INVOICE_REQUEST_THROTTLE.windowMs, random);
}

/** Give back a reserved slot when the request was not accepted (409 already-open, or another refusal). */
export async function releaseInvoiceRequest(keys: { company: string; ip: string | null }) {
  const hashes = [keys.company, ...(keys.ip ? [keys.ip] : [])].sort();
  if (hashes.length === 0) return;
  await unscopedPrisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT "keyHash" FROM "LoginThrottle" WHERE "keyHash" = ANY(${hashes}::text[]) ORDER BY "keyHash" FOR UPDATE`;
    await tx.$executeRaw`
      UPDATE "LoginThrottle" SET
        "failures" = GREATEST("failures" - 1, 0),
        "updatedAt" = (now() AT TIME ZONE 'UTC')
      WHERE "keyHash" = ANY(${hashes}::text[]) AND "failures" > 0`;
  });
}
