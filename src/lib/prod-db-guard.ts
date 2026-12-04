/**
 * Prevents Preview and Development from using a production database (Q2 / preview-db Part A1).
 *
 * Production host names are never hardcoded: this repo is public. The allow-list comes from
 * GEOFIELDS_PROD_DB_HOSTS (comma or whitespace separated host names). On Vercel preview and
 * development the process fails closed if that list is missing, so a mis-pointed DATABASE_URL
 * cannot slip through. Production (VERCEL_ENV=production) always starts.
 *
 * The deny-list alone is not enough (a mistyped or incomplete list, or a new production endpoint,
 * would pass). Preview builds therefore also need a positive match: every database host variable
 * must equal GEOFIELDS_PREVIEW_DB_HOST (or its Neon pooled/unpooled alias). Hosts are never
 * printed in full: messages carry a short mask and a fingerprint.
 */


export const PROD_DB_HOSTS_ENV = "GEOFIELDS_PROD_DB_HOSTS";
/** The one expected Preview database host (positive match). Required on Vercel preview builds. */
export const PREVIEW_DB_HOST_ENV = "GEOFIELDS_PREVIEW_DB_HOST";
/** Optional: the production Neon project id. A matching NEON_PROJECT_ID is refused. Never printed. */
export const PROD_NEON_PROJECT_ID_ENV = "GEOFIELDS_PROD_NEON_PROJECT_ID";

/** Connection-string query parameters that change where the client connects (libpq, node-postgres and the Prisma engine honour them). */
const HOST_OVERRIDE_PARAMS: ReadonlySet<string> = new Set(["host", "hostaddr", "socket", "service"]);

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "host.docker.internal"]);

const URL_ENV_KEYS = [
  "DATABASE_URL",
  "DATABASE_URL_UNPOOLED",
  "POSTGRES_URL",
  "POSTGRES_PRISMA_URL",
  "POSTGRES_URL_NON_POOLING"
] as const;

const HOST_ENV_KEYS = ["PGHOST", "PGHOST_UNPOOLED", "POSTGRES_HOST"] as const;

type Env = Record<string, string | undefined>;

export type DatabaseTarget = {
  source: string;
  host: string;
  database: string;
  isLocal: boolean;
};

export function isLocalDatabaseHost(host: string) {
  return LOCAL_HOSTS.has(normalizeHost(host));
}

export function parseDatabaseUrl(value: string): Pick<DatabaseTarget, "host" | "database"> {
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw new Error("Database guard refused: a connection string is not a parseable URL.");
  }
  if (!/^postgres(ql)?:$/i.test(parsed.protocol)) {
    throw new Error("Database guard refused: a connection string is not a PostgreSQL URL.");
  }
  const host = normalizeHost(parsed.hostname);
  if (!host) {
    throw new Error("Database guard refused: a connection string has no host.");
  }
  // F2 (Scout, Sentinel): the database client lets a query parameter replace the host named in front of the path, so the host this guard
  // checks could be a different one from the host the client connects to. Refused outright, whatever the value, the case of the name or
  // how often it is repeated (the clients disagree on which repeat wins). A comma or a percent sign in the host part is a multi-host or
  // an encoded host: refused too, because the client may try any of them.
  for (const name of parsed.searchParams.keys()) {
    if (HOST_OVERRIDE_PARAMS.has(name.trim().toLowerCase())) {
      throw new Error(`Database guard refused: a connection string uses the "${name.trim().toLowerCase()}" query parameter, which would override the host being checked.`);
    }
  }
  if (/[,%]/.test(parsed.hostname)) {
    throw new Error("Database guard refused: a connection string names more than one host (or an encoded host).");
  }
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, "")).split("?")[0] || "";
  return { host, database };
}

export function readProdDbHosts(env: Env = process.env): string[] {
  const raw = env[PROD_DB_HOSTS_ENV] ?? "";
  return raw
    .split(/[\s,]+/)
    .map((entry) => hostFromAllowListEntry(entry))
    .filter((host): host is string => Boolean(host));
}

export function readPreviewDbHosts(env: Env = process.env): string[] {
  const raw = env[PREVIEW_DB_HOST_ENV] ?? "";
  return raw
    .split(/[\s,]+/)
    .map((entry) => hostFromAllowListEntry(entry))
    .filter((host): host is string => Boolean(host));
}

/** Short, non-reversible-in-practice display form of a host: first 6 and last 9 characters. */
export function maskHost(host: string) {
  if (host.length <= 12) return `${host.slice(0, 2)}…`;
  return `${host.slice(0, 6)}…${host.slice(-9)}`;
}

/** First 12 hex characters of the SHA-256 of the trimmed, lower-cased host. */
export function hostFingerprint(host: string) {
  return sha256Hex(host.trim().toLowerCase()).slice(0, 12);
}

// Pure-JS SHA-256 (FIPS 180-4). This module is also compiled for Next's instrumentation bundle, which
// cannot import node:crypto, and the fingerprint must equal `sha256sum` output so it can be compared.
const SHA256_K = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
];

export function sha256Hex(text: string): string {
  const bytes = Array.from(new TextEncoder().encode(text));
  const bitLength = bytes.length * 8;
  bytes.push(0x80);
  while (bytes.length % 64 !== 56) bytes.push(0);
  const high = Math.floor(bitLength / 0x100000000);
  const low = bitLength >>> 0;
  for (const word of [high, low]) bytes.push((word >>> 24) & 255, (word >>> 16) & 255, (word >>> 8) & 255, word & 255);
  const h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
  const w = new Array<number>(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      const j = offset + i * 4;
      w[i] = ((bytes[j] << 24) | (bytes[j + 1] << 16) | (bytes[j + 2] << 8) | bytes[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, hh] = h;
    for (let i = 0; i < 64; i += 1) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + SHA256_K[i] + w[i]) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0] + a) >>> 0; h[1] = (h[1] + b) >>> 0; h[2] = (h[2] + c) >>> 0; h[3] = (h[3] + d) >>> 0;
    h[4] = (h[4] + e) >>> 0; h[5] = (h[5] + f) >>> 0; h[6] = (h[6] + g) >>> 0; h[7] = (h[7] + hh) >>> 0;
  }
  return h.map((value) => value.toString(16).padStart(8, "0")).join("");
}

function describeHost(host: string) {
  return `${maskHost(host)} (fingerprint ${hostFingerprint(host)})`;
}

/** Exact match, or the Neon pooled/unpooled alias of a listed host (`{name}-pooler.{rest}`). */
export function isListedProdDbHost(host: string, prodHosts: readonly string[]): boolean {
  if (!host || prodHosts.length === 0) return false;
  const listed = new Set(prodHosts.map(normalizeHost));
  return hostAliases(host).some((alias) => listed.has(alias));
}

export function collectDatabaseTargets(env: Env = process.env): DatabaseTarget[] {
  const targets: DatabaseTarget[] = [];
  const seen = new Set<string>();
  const add = (source: string, host: string, database: string) => {
    const key = `${host}::${database}::${source}`;
    if (seen.has(key)) return;
    seen.add(key);
    targets.push({ source, host, database, isLocal: isLocalDatabaseHost(host) });
  };
  for (const key of URL_ENV_KEYS) {
    const value = env[key]?.trim();
    if (!value) continue;
    const parsed = parseDatabaseUrl(value);
    add(key, parsed.host, parsed.database);
  }
  const fallbackDatabase = (env.PGDATABASE || env.POSTGRES_DATABASE || "").trim();
  for (const key of HOST_ENV_KEYS) {
    const value = env[key]?.trim();
    if (!value) continue;
    const host = hostFromAllowListEntry(value);
    if (!host) {
      throw new Error(`Database guard refused: ${key} is not a usable host name.`);
    }
    add(key, host, fallbackDatabase);
  }
  return targets;
}

/**
 * Build-time and server-boot check. No-op unless VERCEL_ENV is preview or development.
 * Production must still start, including when it points at a listed production host.
 */
export function assertPreviewNotOnProdDatabase(env: Env = process.env): void {
  const vercelEnv = env.VERCEL_ENV?.trim();
  if (vercelEnv !== "preview" && vercelEnv !== "development") return;
  const prodHosts = readProdDbHosts(env);
  if (prodHosts.length === 0) {
    throw new Error(
      `Preview/development refused: ${PROD_DB_HOSTS_ENV} is not set. ` +
        "Fail closed: cannot verify the database host is not production."
    );
  }
  const targets = collectDatabaseTargets(env);
  if (targets.length === 0) {
    throw new Error(
      "Preview/development refused: no database host is set, so it is not possible to verify the target."
    );
  }
  refuseListedHosts(targets, prodHosts, "Preview/development refused");
  refuseProdNeonProject(env, "Preview/development refused");
  requirePreviewHostMatch(env, targets, prodHosts, vercelEnv === "preview");
}

/**
 * A CLI must have DATABASE_URL itself in the process environment (fix batch, Dec 4). Prisma also reads a .env file, and this guard only sees `env`: a URL
 * that lives only in .env would be used but never checked, and another URL variable (POSTGRES_URL, DATABASE_URL_UNPOOLED) must not stand in for it.
 */
export function requireDatabaseUrlInEnv(env: Env = process.env): void {
  if (!env.DATABASE_URL?.trim()) {
    throw new Error(
      "Command refused: DATABASE_URL is not set in the process environment (a value that only lives in a .env file is not checked by the host guard)."
    );
  }
}

/**
 * CLI check for migrate/seed: always refuse a listed production host.
 * Local hosts are allowed without the list. A remote host fails closed if the list is missing.
 */
export function assertCliNotOnProdDatabase(env: Env = process.env): void {
  requireDatabaseUrlInEnv(env);
  const targets = collectDatabaseTargets(env);
  if (targets.length === 0) {
    throw new Error("Command refused: DATABASE_URL is not set.");
  }
  const remote = targets.filter((target) => !target.isLocal);
  if (remote.length === 0) return;
  const prodHosts = readProdDbHosts(env);
  if (prodHosts.length === 0) {
    throw new Error(
      `Command refused: ${PROD_DB_HOSTS_ENV} is not set. ` +
        "Fail closed: a remote database host cannot be checked against production."
    );
  }
  refuseListedHosts(targets, prodHosts, "Command refused");
  refuseProdNeonProject(env, "Command refused");
}

function refuseListedHosts(targets: DatabaseTarget[], prodHosts: readonly string[], prefix: string) {
  const blocked = targets.filter((target) => isListedProdDbHost(target.host, prodHosts));
  if (blocked.length === 0) return;
  const hosts = [...new Set(blocked.map((target) => describeHost(target.host)))].join(", ");
  throw new Error(`${prefix}: ${hosts} is a production database host.`);
}

function refuseProdNeonProject(env: Env, prefix: string) {
  const prodProject = env[PROD_NEON_PROJECT_ID_ENV]?.trim();
  const project = env.NEON_PROJECT_ID?.trim();
  if (prodProject && project && prodProject === project) {
    throw new Error(`${prefix}: NEON_PROJECT_ID is the production Neon project.`);
  }
}

/**
 * Positive check. On preview the expected host is required (fail closed when unset); on development
 * it is enforced only when set. Every URL and PGHOST* target must match, local hosts included.
 */
function requirePreviewHostMatch(env: Env, targets: DatabaseTarget[], prodHosts: readonly string[], required: boolean) {
  const prefix = "Preview/development refused";
  const expected = readPreviewDbHosts(env);
  if (expected.length === 0) {
    if (!required) return;
    throw new Error(
      `${prefix}: ${PREVIEW_DB_HOST_ENV} is not set. ` +
        "Fail closed: the Preview database host must be named so it can be matched, not only checked against the production list."
    );
  }
  const listedExpected = expected.filter((host) => isListedProdDbHost(host, prodHosts));
  if (listedExpected.length > 0) {
    throw new Error(`${prefix}: ${PREVIEW_DB_HOST_ENV} names a production database host (${describeHost(listedExpected[0])}).`);
  }
  const mismatched = targets.filter((target) => !isListedProdDbHost(target.host, expected));
  if (mismatched.length === 0) return;
  const hosts = [...new Set(mismatched.map((target) => `${target.source} ${describeHost(target.host)}`))].join(", ");
  throw new Error(`${prefix}: ${hosts} does not match the expected Preview database host (${PREVIEW_DB_HOST_ENV}).`);
}

/**
 * Hides database URLs and every host named in the database/host variables, the production list and
 * the expected Preview host. For anything that prints a guard error or captured child output.
 */
export function scrubHosts(text: string, env: Env = process.env): string {
  let out = text.replace(/postgres(?:ql)?:\/\/[^\s'"`)]+/gi, "<database url hidden>");
  const hosts = new Set<string>();
  const tryAdd = (fn: () => string | null | undefined) => {
    try {
      const host = fn();
      if (host && host.length >= 4) hosts.add(host);
    } catch {
      /* unparseable value: nothing to mask */
    }
  };
  for (const key of URL_ENV_KEYS) {
    const value = env[key]?.trim();
    if (!value) continue;
    tryAdd(() => normalizeHost(new URL(value).hostname));
    // A refused `?host=` / `?hostaddr=` value is still a host name that must not reach a log.
    // The parameter names are matched whatever their case (the guard refuses them case-insensitively too).
    tryAdd(() => { for (const [name, v] of new URL(value).searchParams) if (HOST_OVERRIDE_PARAMS.has(name.trim().toLowerCase())) tryAdd(() => normalizeHost(v)); return null; });
  }
  for (const key of HOST_ENV_KEYS) {
    const value = env[key]?.trim();
    if (value) tryAdd(() => hostFromAllowListEntry(value));
  }
  for (const entry of [...readProdDbHostsSafe(env), ...readPreviewDbHostsSafe(env)]) tryAdd(() => entry);
  for (const host of [...hosts].sort((a, b) => b.length - a.length)) {
    // Host names are case-insensitive: mask every spelling of the host.
    out = out.replace(new RegExp(host.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "gi"), maskHost(host));
  }
  return out;
}

function readProdDbHostsSafe(env: Env) {
  try { return readProdDbHosts(env); } catch { return []; }
}

function readPreviewDbHostsSafe(env: Env) {
  try { return readPreviewDbHosts(env); } catch { return []; }
}

function normalizeHost(host: string) {
  return host.trim().toLowerCase().replace(/^\[/, "").replace(/\]$/, "").replace(/\.$/, "");
}

function hostFromAllowListEntry(entry: string): string | null {
  const value = entry.trim();
  if (!value) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) {
    try {
      return normalizeHost(new URL(value).hostname);
    } catch {
      throw new Error("Database guard refused: an allow-list entry looked like a URL but was not parseable.");
    }
  }
  const withoutBrackets = value.replace(/^\[/, "").replace(/\](?::\d+)?$/, "");
  return normalizeHost(withoutBrackets.replace(/:\d+$/, ""));
}

function hostAliases(host: string): string[] {
  const normalized = normalizeHost(host);
  const aliases = [normalized];
  const pooled = /^([^.]+)-pooler(\..+)$/.exec(normalized);
  if (pooled) {
    aliases.push(`${pooled[1]}${pooled[2]}`);
  } else {
    const dotted = /^([^.]+)(\..+)$/.exec(normalized);
    if (dotted) aliases.push(`${dotted[1]}-pooler${dotted[2]}`);
  }
  return aliases;
}
