/**
 * Fail-closed guard for smoke tests, seed, and other scripts that write test data.
 * Allows only a clearly local or explicitly allowlisted QA database target.
 * Never prints a URL, host, user, password, or query string.
 */

import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import {
  assertPreviewNotOnProdDatabase,
  isListedProdDbHost,
  parseDatabaseUrl,
  readPreviewDbHosts,
  readProdDbHosts
} from "../../src/lib/prod-db-guard";

const URL_VARS = ["DATABASE_URL", "DATABASE_URL_UNPOOLED"] as const;
const HOST_VAR = "PGHOST";
const SERVICE_VAR = "PGSERVICE";
export const QA_DB_HOSTS_ENV = "GEVRO_QA_DB_HOSTS";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);
const TARGET_VARS = [...URL_VARS, HOST_VAR, SERVICE_VAR] as const;

type Env = Record<string, string | undefined>;

export class LocalDbGuardError extends Error {
  readonly variable?: string;
  constructor(message: string, variable?: string) {
    super(message);
    this.name = "LocalDbGuardError";
    this.variable = variable;
  }
}

function isSet(value: string | undefined): value is string {
  return value !== undefined;
}

function readAllowlist(env: Env): Set<string> {
  const raw = env[QA_DB_HOSTS_ENV] ?? "";
  return new Set(
    raw
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0)
  );
}

function normalizeHost(value: string): string {
  let host = value.trim();
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }
  const zone = host.indexOf("%");
  if (zone !== -1 && host.includes(":")) {
    host = host.slice(0, zone);
  }
  return host;
}

function isSocketHost(host: string): boolean {
  return host === "" || host.startsWith("/");
}

function isAllowedHost(host: string, allowlist: Set<string>): boolean {
  const normalized = normalizeHost(host);
  if (isSocketHost(normalized)) {
    return true;
  }
  if (LOCAL_HOSTS.has(normalized.toLowerCase())) {
    return true;
  }
  return allowlist.has(normalized);
}

function refuse(message: string, variable?: string): never {
  throw new LocalDbGuardError(message, variable);
}

function rawAuthority(value: string): string | null {
  const match = value.match(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/([^/?#]*)/);
  return match ? match[1] : null;
}

function hostFromAuthority(authority: string): string {
  const lastAt = authority.lastIndexOf("@");
  const hostPort = lastAt === -1 ? authority : authority.slice(lastAt + 1);
  return hostPort;
}

function collectQueryHosts(parsed: URL): string[] {
  const hosts: string[] = [];
  for (const key of ["host", "hostaddr"]) {
    for (const raw of parsed.searchParams.getAll(key)) {
      for (const part of raw.split(",")) {
        const host = normalizeHost(part);
        if (host.length > 0) {
          hosts.push(host);
        }
      }
    }
  }
  return hosts;
}

function hostFromUrlHostname(hostname: string): string {
  const normalized = normalizeHost(hostname);
  if (isSocketHost(normalized) || !/%/.test(hostname)) {
    return normalized;
  }
  try {
    const decoded = normalizeHost(decodeURIComponent(hostname));
    if (isSocketHost(decoded)) {
      return decoded;
    }
  } catch {
    // Keep the unresolved hostname; the allow-check will refuse it unless allowlisted verbatim.
  }
  return normalized;
}

function isAmbiguousOrMultiHost(rawHostPort: string, parsedHostname: string): boolean {
  if (/,/.test(rawHostPort) || /,/.test(parsedHostname)) {
    return true;
  }
  if (!/%/.test(rawHostPort)) {
    return false;
  }
  // Percent-encoding is allowed only for a Unix socket path (host starting with "/").
  let decoded = rawHostPort;
  try {
    decoded = decodeURIComponent(rawHostPort);
  } catch {
    return true;
  }
  const host = decoded.startsWith("[")
    ? decoded
    : decoded.replace(/:([0-9]+)$/, "");
  return !isSocketHost(normalizeHost(host));
}

function assertPostgresUrl(varName: string, value: string, allowlist: Set<string>): void {
  const trimmed = value.trim();
  if (!trimmed) {
    refuse(
      `${varName} is set but empty. The guard refuses empty database targets.`,
      varName
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    refuse(
      `${varName} is not a parseable database URL. The guard refuses unparseable targets.`,
      varName
    );
  }

  if (!/^postgres(ql)?:$/i.test(parsed.protocol)) {
    refuse(
      `${varName} is not a PostgreSQL URL. The guard only accepts postgres or postgresql URLs.`,
      varName
    );
  }

  for (const name of parsed.searchParams.keys()) {
    if (name.trim().toLowerCase() === "service") {
      refuse(
        `${varName} uses a service query parameter. The guard refuses PostgreSQL service-file targets; the default is to refuse.`,
        varName
      );
    }
  }

  const authority = rawAuthority(trimmed);
  if (authority) {
    const rawHost = hostFromAuthority(authority);
    if (isAmbiguousOrMultiHost(rawHost, parsed.hostname)) {
      refuse(
        `${varName} names more than one host or uses an encoded host. The guard refuses multi-host and encoded-host connection strings.`,
        varName
      );
    }
  }

  if (/,/.test(parsed.hostname)) {
    refuse(
      `${varName} names more than one host or uses an encoded host. The guard refuses multi-host and encoded-host connection strings.`,
      varName
    );
  }

  const hosts: string[] = [];
  if (parsed.hostname) {
    hosts.push(hostFromUrlHostname(parsed.hostname));
  }
  hosts.push(...collectQueryHosts(parsed));

  if (hosts.length === 0) {
    // Empty host (postgresql:///dbname) is a libpq Unix socket default.
    return;
  }

  for (const host of hosts) {
    if (!isAllowedHost(host, allowlist)) {
      refuse(
        `${varName} is not a local or allowlisted QA database host. The guard only allows localhost, 127.0.0.1, ::1, a Unix socket, or a hostname listed in ${QA_DB_HOSTS_ENV}.`,
        varName
      );
    }
  }
}

function assertPgHost(value: string, allowlist: Set<string>): void {
  const trimmed = value.trim();
  if (!trimmed) {
    // Empty PGHOST is libpq's default Unix socket.
    return;
  }
  if (/[,%]/.test(trimmed) && !trimmed.startsWith("/")) {
    refuse(
      `${HOST_VAR} names more than one host or uses an encoded host. The guard refuses multi-host and encoded-host targets.`,
      HOST_VAR
    );
  }
  const hosts = trimmed.startsWith("/")
    ? [trimmed]
    : trimmed.split(",").map((part) => normalizeHost(part)).filter(Boolean);
  for (const host of hosts) {
    if (!isAllowedHost(host, allowlist)) {
      refuse(
        `${HOST_VAR} is not a local or allowlisted QA database host. The guard only allows localhost, 127.0.0.1, ::1, a Unix socket, or a hostname listed in ${QA_DB_HOSTS_ENV}.`,
        HOST_VAR
      );
    }
  }
}

function hasAnyTarget(env: Env): boolean {
  return TARGET_VARS.some((name) => isSet(env[name]));
}

/** Throws unless every set database target is clearly local or allowlisted QA. */
export function assertLocalDb(env: Env = process.env): void {
  const nodeEnv = env.NODE_ENV?.trim().toLowerCase();
  if (nodeEnv === "production") {
    refuse(
      "NODE_ENV is production. The guard refuses to run when NODE_ENV=production.",
      "NODE_ENV"
    );
  }

  if (isSet(env.VERCEL)) {
    refuse(
      "VERCEL is set. The guard refuses to run when the VERCEL environment variable is set (any value).",
      "VERCEL"
    );
  }

  if (isSet(env[SERVICE_VAR])) {
    refuse(
      `${SERVICE_VAR} is set. The guard refuses PostgreSQL service-file targets; the default is to refuse.`,
      SERVICE_VAR
    );
  }

  if (!hasAnyTarget(env)) {
    refuse(
      "No database target is set. The guard requires DATABASE_URL, DATABASE_URL_UNPOOLED, or PGHOST to point at a local or allowlisted QA database."
    );
  }

  const allowlist = readAllowlist(env);

  for (const name of URL_VARS) {
    if (isSet(env[name])) {
      assertPostgresUrl(name, env[name]!, allowlist);
    }
  }

  if (isSet(env[HOST_VAR])) {
    assertPgHost(env[HOST_VAR]!, allowlist);
  }
}

/**
 * The seed's entry point. Identical to assertLocalDb except for one case: a Vercel Preview build seeding the isolated Preview database
 * (the build runs with NODE_ENV=production and VERCEL set, which assertLocalDb always refuses). That case is allowed only when ALL hold:
 * VERCEL_ENV is exactly "preview"; GEOFIELDS_PREVIEW_DB_HOST and GEOFIELDS_PROD_DB_HOSTS are both set; DATABASE_URL's host is the preview
 * host (or its -pooler alias) and is not a listed production host; and the shared Preview/prod-host guard accepts every other database
 * URL and host variable (so a second variable pointing at another database refuses). It reuses that guard instead of repeating its rules.
 * Anything else, including any error while checking, falls through to assertLocalDb, so the refusal is the one it always gave.
 */
export function assertLocalDbOrPreview(env: Env = process.env): void {
  if (isPreviewSeedTarget(env)) {
    return;
  }
  assertLocalDb(env);
}

function isPreviewSeedTarget(env: Env): boolean {
  if (env.VERCEL_ENV !== "preview" || isSet(env[SERVICE_VAR])) {
    return false;
  }
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    return false;
  }
  try {
    const previewHosts = readPreviewDbHosts(env);
    const prodHosts = readProdDbHosts(env);
    if (previewHosts.length === 0 || prodHosts.length === 0) {
      return false;
    }
    const { host } = parseDatabaseUrl(databaseUrl);
    if (isListedProdDbHost(host, prodHosts) || !isListedProdDbHost(host, previewHosts)) {
      return false;
    }
    assertPreviewNotOnProdDatabase(env);
    return true;
  } catch {
    return false;
  }
}

function isDirectCli(): boolean {
  const entry = process.argv[1];
  if (!entry) {
    return false;
  }
  try {
    return import.meta.url === pathToFileURL(resolve(entry)).href;
  } catch {
    return false;
  }
}

if (isDirectCli()) {
  try {
    assertLocalDb();
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Local database guard refused.";
    console.error(message);
    process.exit(1);
  }
}
