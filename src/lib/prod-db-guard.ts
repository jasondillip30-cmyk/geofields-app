/**
 * Prevents Preview and Development from using a production database (Q2 / preview-db Part A1).
 *
 * Production host names are never hardcoded: this repo is public. The allow-list comes from
 * GEOFIELDS_PROD_DB_HOSTS (comma or whitespace separated host names). On Vercel preview and
 * development the process fails closed if that list is missing, so a mis-pointed DATABASE_URL
 * cannot slip through. Production (VERCEL_ENV=production) always starts.
 */

export const PROD_DB_HOSTS_ENV = "GEOFIELDS_PROD_DB_HOSTS";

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
}

/**
 * CLI check for migrate/seed: always refuse a listed production host.
 * Local hosts are allowed without the list. A remote host fails closed if the list is missing.
 */
export function assertCliNotOnProdDatabase(env: Env = process.env): void {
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
}

function refuseListedHosts(targets: DatabaseTarget[], prodHosts: readonly string[], prefix: string) {
  const blocked = targets.filter((target) => isListedProdDbHost(target.host, prodHosts));
  if (blocked.length === 0) return;
  const hosts = [...new Set(blocked.map((target) => target.host))].join(", ");
  throw new Error(`${prefix}: ${hosts} is a production database host.`);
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
