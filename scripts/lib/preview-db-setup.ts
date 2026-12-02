/**
 * Vercel Preview-only database setup (runs from `npm run vercel-build`, before `next build`).
 *
 * When VERCEL_ENV=preview it (1) runs the production-host guard (fail closed without
 * GEOFIELDS_PROD_DB_HOSTS), (2) applies `prisma migrate deploy` through the unpooled URL the
 * Neon integration provides, then (3) seeds synthetic data once, only if the database has no
 * users. Production and development builds skip all of it. Logs carry only a masked host and a
 * short fingerprint, never a URL, user or password.
 */
import { createHash } from "node:crypto";

import { assertPreviewNotOnProdDatabase, parseDatabaseUrl } from "../../src/lib/prod-db-guard";
import { PREVIEW_SEED_OK_ENV } from "./seed-safety";

type Env = Record<string, string | undefined>;

export type PreviewDbTarget = {
  pooledUrl: string;
  unpooledUrl: string;
  host: string;
  database: string;
};

export type PreviewDbDeps = {
  /** Runs `prisma migrate deploy` with DATABASE_URL set to the unpooled URL. Returns captured output. */
  migrate: (unpooledUrl: string) => Promise<string>;
  /** Number of rows in the User table, read through the unpooled URL. */
  countUsers: (unpooledUrl: string) => Promise<number>;
  /** Runs the synthetic seed with the given extra env. Returns captured output. */
  seed: (extraEnv: Env) => Promise<string>;
  log: (line: string) => void;
};

export type PreviewDbResult =
  | { status: "skipped"; reason: string }
  | { status: "done"; migrated: true; seeded: boolean; host: string };

export function isPreviewBuild(env: Env = process.env) {
  return env.VERCEL_ENV?.trim() === "preview";
}

export function maskHost(host: string) {
  if (host.length <= 12) return `${host.slice(0, 2)}…`;
  return `${host.slice(0, 6)}…${host.slice(-9)}`;
}

export function hostFingerprint(host: string) {
  return createHash("sha256").update(host.trim().toLowerCase()).digest("hex").slice(0, 12);
}

/** Neon serves the pooled endpoint as `<name>-pooler.<rest>`; both must be the same database endpoint. */
function endpointOf(host: string) {
  return host.replace(/^([^.]+)-pooler(\.)/, "$1$2");
}

export function resolvePreviewDbTarget(env: Env = process.env): PreviewDbTarget {
  // Fail closed first: missing list, listed host in any URL/host variable, no host at all.
  assertPreviewNotOnProdDatabase(env);
  const pooledUrl = env.DATABASE_URL?.trim();
  const unpooledUrl = (env.DATABASE_URL_UNPOOLED || env.POSTGRES_URL_NON_POOLING)?.trim();
  if (!pooledUrl) {
    throw new Error("Preview database setup refused: DATABASE_URL is not set.");
  }
  if (!unpooledUrl) {
    throw new Error(
      "Preview database setup refused: the unpooled database URL (DATABASE_URL_UNPOOLED) is not set. " +
        "Connect the Preview database in Vercel Storage so it is provided."
    );
  }
  const pooled = parseDatabaseUrl(pooledUrl);
  const unpooled = parseDatabaseUrl(unpooledUrl);
  if (endpointOf(pooled.host) !== endpointOf(unpooled.host) || pooled.database !== unpooled.database) {
    throw new Error("Preview database setup refused: the two database URLs point at different databases.");
  }
  if (!unpooled.database) {
    throw new Error("Preview database setup refused: the database URL has no database name.");
  }
  return { pooledUrl, unpooledUrl, host: unpooled.host, database: unpooled.database };
}

/** Removes URLs, hosts, the database user/password and the seed password from captured output. */
export function scrubOutput(text: string, env: Env = process.env) {
  let out = text.replace(/postgres(?:ql)?:\/\/[^\s'"`)]+/gi, "<database url hidden>");
  const hiddenValues = new Set<string>();
  for (const key of ["DATABASE_URL", "DATABASE_URL_UNPOOLED", "POSTGRES_URL_NON_POOLING"]) {
    const value = env[key]?.trim();
    if (!value) continue;
    try {
      const url = new URL(value);
      for (const part of [url.password, decodeURIComponent(url.password), url.username]) {
        if (part && part.length >= 4) hiddenValues.add(part);
      }
      hiddenValues.add(url.hostname.toLowerCase());
    } catch {
      /* not parseable: the guard has already refused it */
    }
  }
  for (const key of ["SEED_DEFAULT_PASSWORD", "PGPASSWORD", "POSTGRES_PASSWORD"]) {
    const value = env[key]?.trim();
    if (value && value.length >= 4) hiddenValues.add(value);
  }
  for (const value of hiddenValues) {
    const masked = value.includes(".") ? maskHost(value) : "<hidden>";
    out = out.split(value).join(masked);
  }
  return out;
}

export async function runPreviewDbSetup(env: Env, deps: PreviewDbDeps): Promise<PreviewDbResult> {
  if (!isPreviewBuild(env)) {
    deps.log(`[preview-db] skipped: VERCEL_ENV is ${env.VERCEL_ENV?.trim() || "not set"}, not preview.`);
    return { status: "skipped", reason: "not a preview build" };
  }
  const target = resolvePreviewDbTarget(env);
  deps.log(`[preview-db] target ${maskHost(target.host)} (fingerprint ${hostFingerprint(target.host)}), database ${target.database}`);

  const migrateOutput = await deps.migrate(target.unpooledUrl);
  deps.log(`[preview-db] migrations applied (prisma migrate deploy).`);
  for (const line of scrubOutput(migrateOutput, env).split(/\r?\n/).filter(Boolean)) deps.log(`[prisma] ${line}`);

  const users = await deps.countUsers(target.unpooledUrl);
  if (users > 0) {
    deps.log(`[preview-db] seed skipped: the database already has ${users} user(s).`);
    return { status: "done", migrated: true, seeded: false, host: target.host };
  }
  if (!env.SEED_DEFAULT_PASSWORD || env.SEED_DEFAULT_PASSWORD.trim().length < 12) {
    deps.log("[preview-db] seed skipped: SEED_DEFAULT_PASSWORD is not set (12+ characters). The database stays empty until it is set and the preview is redeployed.");
    return { status: "done", migrated: true, seeded: false, host: target.host };
  }
  const seedOutput = await deps.seed({
    DATABASE_URL: target.unpooledUrl,
    [PREVIEW_SEED_OK_ENV]: `${target.host}/${target.database}`
  });
  for (const line of scrubOutput(seedOutput, env).split(/\r?\n/).filter(Boolean)) deps.log(`[seed] ${line}`);
  deps.log("[preview-db] synthetic seed applied (database was empty).");
  return { status: "done", migrated: true, seeded: true, host: target.host };
}
