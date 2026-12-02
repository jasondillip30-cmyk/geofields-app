/**
 * Safety checks for destructive demo seeding.
 *
 * `prisma/seed.ts` deletes users, projects, inventory, expenses and reports before inserting
 * synthetic data. It must only ever run against a disposable local or isolated QA database.
 */

import { isListedProdDbHost, readProdDbHosts } from "../../src/lib/prod-db-guard";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]", "host.docker.internal"]);
const PRODUCTION_LIKE_NAME = /(^|[^a-z])(prod|production|live|main)([^a-z]|$)/i;
const DISPOSABLE_NAME = /(qa|test|sandbox|scratch|demo|dev|local)/i;

export const SEED_ALLOW_REMOTE_ENV = "GEOFIELDS_SEED_ALLOW_REMOTE";
export const SEED_ALLOW_NON_EMPTY_ENV = "GEOFIELDS_SEED_ALLOW_NON_EMPTY";
export const SEED_PASSWORD_ENV = "SEED_DEFAULT_PASSWORD";
export const MIN_SEED_PASSWORD_LENGTH = 12;

type Env = Record<string, string | undefined>;

export interface SeedTarget {
  host: string;
  database: string;
  isLocal: boolean;
}

export function describeSeedTarget(databaseUrl: string): SeedTarget {
  let parsed: URL;
  try {
    parsed = new URL(databaseUrl);
  } catch {
    throw new Error("Seed refused: DATABASE_URL is not a parseable URL.");
  }
  if (!/^postgres(ql)?:$/i.test(parsed.protocol)) {
    throw new Error("Seed refused: DATABASE_URL must be a PostgreSQL connection string.");
  }
  const host = parsed.hostname.toLowerCase();
  const database = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  return { host, database, isLocal: LOCAL_HOSTS.has(host) };
}

/** Throws unless the environment is clearly a disposable local or explicitly acknowledged QA database. */
export function assertSafeSeedTarget(env: Env = process.env): SeedTarget {
  if (env.NODE_ENV === "production") {
    throw new Error("Seed refused: NODE_ENV=production. The demo seed deletes business data.");
  }
  if (env.VERCEL || env.VERCEL_ENV || env.CI_PRODUCTION) {
    throw new Error("Seed refused: running inside a Vercel/production environment.");
  }
  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error("Seed refused: DATABASE_URL is not set.");
  }
  const target = describeSeedTarget(databaseUrl);
  if (!target.database) {
    throw new Error("Seed refused: DATABASE_URL has no database name.");
  }
  const prodHosts = readProdDbHosts(env);
  if (isListedProdDbHost(target.host, prodHosts)) {
    throw new Error(`Seed refused: ${target.host} is a production database host.`);
  }
  if (PRODUCTION_LIKE_NAME.test(target.database) || PRODUCTION_LIKE_NAME.test(target.host)) {
    throw new Error(
      `Seed refused: database "${target.database}" on ${target.host} looks like a production target.`
    );
  }
  if (target.isLocal) {
    return target;
  }
  const acknowledged = env[SEED_ALLOW_REMOTE_ENV]?.trim();
  const expected = `${target.host}/${target.database}`;
  if (acknowledged !== expected) {
    throw new Error(
      `Seed refused: ${target.host} is not a local host. To seed an isolated remote QA database, set ` +
        `${SEED_ALLOW_REMOTE_ENV}=${expected} (the database name must also indicate qa/test/sandbox/demo).`
    );
  }
  if (!DISPOSABLE_NAME.test(target.database)) {
    throw new Error(
      `Seed refused: remote database "${target.database}" does not look disposable (expected qa/test/sandbox/demo in its name).`
    );
  }
  return target;
}

/** Returns the shared synthetic-account password from the environment, never from source. */
export function requireSeedPassword(env: Env = process.env): string {
  const value = env[SEED_PASSWORD_ENV];
  if (!value || value.trim().length < MIN_SEED_PASSWORD_LENGTH) {
    throw new Error(
      `Seed refused: set ${SEED_PASSWORD_ENV} (at least ${MIN_SEED_PASSWORD_LENGTH} characters) for the synthetic demo accounts.`
    );
  }
  return value;
}

/** Refuses to wipe a database that already holds users other than the synthetic seed accounts. */
export function assertNoForeignUsers(
  existingUserIds: string[],
  seedUserIds: string[],
  env: Env = process.env
): void {
  if (env[SEED_ALLOW_NON_EMPTY_ENV] === "1") {
    return;
  }
  const seedIds = new Set(seedUserIds);
  const foreign = existingUserIds.filter((id) => !seedIds.has(id));
  if (foreign.length > 0) {
    throw new Error(
      `Seed refused: database already contains ${foreign.length} user(s) that are not synthetic seed accounts. ` +
        `This looks like real data. (Set ${SEED_ALLOW_NON_EMPTY_ENV}=1 only for a disposable QA database.)`
    );
  }
}
