// Vercel Preview-only database setup: guard, migrate deploy (unpooled URL), seed only when empty.
// Unit parts use injected dependencies and synthetic hosts. The last part runs the real thing
// (prisma migrate deploy + prisma/seed.ts) against a fresh throwaway local database.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";

import { PrismaClient } from "@prisma/client";

import {
  hostFingerprint,
  maskHost,
  runPreviewDbSetup,
  scrubOutput,
  type PreviewDbDeps
} from "./lib/preview-db-setup";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

const PROD_HOST = "ep-fake-alpha-00000000.example.neon.tech";
const PROD_POOLER = "ep-fake-alpha-00000000-pooler.example.neon.tech";
const PREVIEW_HOST = "ep-fake-bravo-11111111.example.neon.tech";
const PREVIEW_POOLER = "ep-fake-bravo-11111111-pooler.example.neon.tech";
const SECRET = "synthetic-preview-secret-pw";
const SEED_PASSWORD = "synthetic-seed-password-1";
const url = (host: string, database = "neondb") => `postgresql://preview_owner:${SECRET}@${host}/${database}?sslmode=require`;
const LIST = `${PROD_HOST},${PROD_POOLER}`;
const goodEnv = {
  VERCEL_ENV: "preview",
  GEOFIELDS_PROD_DB_HOSTS: LIST,
  GEOFIELDS_PREVIEW_DB_HOST: PREVIEW_HOST,
  DATABASE_URL: url(PREVIEW_POOLER),
  DATABASE_URL_UNPOOLED: url(PREVIEW_HOST),
  SEED_DEFAULT_PASSWORD: SEED_PASSWORD
};

function fakeDeps(users: number) {
  const calls = { migrate: [] as string[], seed: [] as Array<Record<string, string | undefined>>, count: 0 };
  const logs: string[] = [];
  const deps: PreviewDbDeps = {
    migrate: async (unpooledUrl) => {
      calls.migrate.push(unpooledUrl);
      return `Datasource "db": PostgreSQL database "neondb" at "${PREVIEW_HOST}:5432"\n${url(PREVIEW_HOST)}\nAll migrations have been successfully applied.`;
    },
    countUsers: async () => { calls.count += 1; return users; },
    seed: async (extra) => { calls.seed.push(extra); return `[seed] using ${SEED_PASSWORD} on ${PREVIEW_HOST}`; },
    log: (line) => logs.push(line)
  };
  return { deps, calls, logs };
}

async function rejects(env: Record<string, string | undefined>, pattern: RegExp, label: string) {
  const { deps, calls } = fakeDeps(0);
  await assert.rejects(() => runPreviewDbSetup(env, deps), pattern, label);
  assert.equal(calls.migrate.length + calls.seed.length + calls.count, 0, `${label}: nothing may run`);
}

async function unitTests() {
  // Preview runs it: migrate through the UNPOOLED url, then seed because the database is empty.
  {
    const { deps, calls, logs } = fakeDeps(0);
    const result = await runPreviewDbSetup(goodEnv, deps);
    assert.deepEqual(result, { status: "done", migrated: true, seeded: true, host: PREVIEW_HOST });
    assert.deepEqual(calls.migrate, [url(PREVIEW_HOST)], "migrate uses the unpooled URL");
    assert.equal(calls.seed.length, 1);
    assert.equal(calls.seed[0].DATABASE_URL, url(PREVIEW_HOST));
    assert.equal(calls.seed[0].GEOFIELDS_PREVIEW_SEED_OK, `${PREVIEW_HOST}/neondb`);
    const text = logs.join("\n");
    assert.match(text, new RegExp(`fingerprint ${hostFingerprint(PREVIEW_HOST)}`));
    assert.match(text, new RegExp(maskHost(PREVIEW_HOST).replace(/[.…]/g, (c) => `\\${c}`)));
    assert.doesNotMatch(text, /postgres(ql)?:\/\//i, "no URL in logs");
    assert.doesNotMatch(text, new RegExp(SECRET), "no database password in logs");
    assert.doesNotMatch(text, new RegExp(SEED_PASSWORD), "no seed password in logs");
    assert.doesNotMatch(text, /preview_owner/, "no database user in logs");
    assert.equal(text.includes(PREVIEW_HOST), false, "no full host in logs");
  }

  // Idempotent: a database that already has users is migrated but never seeded again.
  {
    const { deps, calls, logs } = fakeDeps(7);
    const result = await runPreviewDbSetup(goodEnv, deps);
    assert.deepEqual(result, { status: "done", migrated: true, seeded: false, host: PREVIEW_HOST });
    assert.equal(calls.migrate.length, 1);
    assert.equal(calls.seed.length, 0);
    assert.match(logs.join("\n"), /seed skipped: the database already has 7 user/);
  }

  // No seed password: migrate, skip the seed, say why (does not fail the build).
  {
    const { deps, calls, logs } = fakeDeps(0);
    const result = await runPreviewDbSetup({ ...goodEnv, SEED_DEFAULT_PASSWORD: undefined }, deps);
    assert.equal(result.status === "done" && result.seeded, false);
    assert.equal(calls.migrate.length, 1);
    assert.equal(calls.seed.length, 0);
    assert.match(logs.join("\n"), /SEED_DEFAULT_PASSWORD is not set/);
  }

  // Production and development builds skip it entirely.
  for (const vercelEnv of ["production", "development", undefined]) {
    const { deps, calls } = fakeDeps(0);
    const result = await runPreviewDbSetup({ ...goodEnv, VERCEL_ENV: vercelEnv, GEOFIELDS_PROD_DB_HOSTS: undefined, DATABASE_URL: url(PROD_HOST) }, deps);
    assert.equal(result.status, "skipped", `VERCEL_ENV=${vercelEnv} skips`);
    assert.equal(calls.migrate.length + calls.seed.length + calls.count, 0);
  }

  // The guard refuses production hosts, in any of the URLs; a missing list fails closed.
  await rejects({ ...goodEnv, DATABASE_URL: url(PROD_POOLER), DATABASE_URL_UNPOOLED: url(PROD_HOST) }, /production database host/, "prod hosts");
  await rejects({ ...goodEnv, DATABASE_URL_UNPOOLED: url(PROD_HOST) }, /production database host/, "prod unpooled only");
  await rejects({ ...goodEnv, DATABASE_URL: url(PROD_POOLER) }, /production database host/, "prod pooled only");
  await rejects({ ...goodEnv, GEOFIELDS_PROD_DB_HOSTS: undefined }, /Fail closed/, "missing list");
  await rejects({ ...goodEnv, GEOFIELDS_PROD_DB_HOSTS: "   " }, /Fail closed/, "blank list");
  // Positive match: the expected Preview host must be named and every host variable must equal it.
  const OTHER = "ep-fake-charlie-22222222.example.neon.tech";
  await rejects({ ...goodEnv, GEOFIELDS_PREVIEW_DB_HOST: undefined }, /GEOFIELDS_PREVIEW_DB_HOST is not set/, "missing expected preview host");
  await rejects({ ...goodEnv, GEOFIELDS_PROD_DB_HOSTS: "ep-fake-typo-99999999.example.neon.tech", DATABASE_URL: url(PROD_POOLER), DATABASE_URL_UNPOOLED: url(PROD_HOST) }, /does not match the expected Preview/, "prod host missing from a mistyped list");
  await rejects({ ...goodEnv, DATABASE_URL: url(OTHER), DATABASE_URL_UNPOOLED: url(OTHER) }, /does not match the expected Preview/, "unknown host");
  await rejects({ ...goodEnv, PGHOST: OTHER }, /does not match the expected Preview/, "PGHOST mismatch");
  await rejects({ ...goodEnv, POSTGRES_HOST: PROD_HOST }, /production database host/, "POSTGRES_HOST on a listed host");
  await rejects({ ...goodEnv, DATABASE_URL_UNPOOLED: undefined }, /unpooled database URL/, "missing unpooled url");
  await rejects({ ...goodEnv, DATABASE_URL_UNPOOLED: url("ep-fake-charlie-22222222.example.neon.tech") }, /does not match the expected Preview/, "two different databases (the positive match now catches it first)");
  await rejects({ ...goodEnv, DATABASE_URL_UNPOOLED: url(PREVIEW_HOST, "other_db") }, /different databases/, "two different database names");

  // The fall-back unpooled name Neon also provides.
  {
    const { deps, calls } = fakeDeps(1);
    await runPreviewDbSetup({ ...goodEnv, DATABASE_URL_UNPOOLED: undefined, POSTGRES_URL_NON_POOLING: url(PREVIEW_HOST) }, deps);
    assert.deepEqual(calls.migrate, [url(PREVIEW_HOST)]);
  }

  // Scrubbing
  const scrubbed = scrubOutput(`connect ${url(PREVIEW_HOST)} as preview_owner pw ${SECRET} at ${PREVIEW_HOST}`, goodEnv);
  {
    // PGHOST*, POSTGRES_HOST and POSTGRES_URL hosts, and the listed hosts, are masked too.
    const extra = { ...goodEnv, PGHOST: PROD_HOST, POSTGRES_HOST: PROD_POOLER, POSTGRES_URL: url("ep-fake-charlie-22222222.example.neon.tech") };
    const text = scrubOutput(`a ${PROD_HOST} b ${PROD_POOLER} c ep-fake-charlie-22222222.example.neon.tech`, extra);
    for (const host of [PROD_HOST, PROD_POOLER, "ep-fake-charlie-22222222.example.neon.tech"]) assert.equal(text.includes(host), false);
  }
  assert.doesNotMatch(scrubbed, /postgres(ql)?:\/\/|preview_owner|synthetic-preview-secret-pw/);
  assert.equal(scrubbed.includes(PREVIEW_HOST), false);
}

function spawnSetup(env: Record<string, string | undefined>) {
  const clean: Record<string, string> = {};
  for (const [key, value] of Object.entries({ PATH: process.env.PATH, HOME: process.env.HOME, ...env })) if (value !== undefined) clean[key] = value;
  return spawnSync("node", ["--import", "tsx", "scripts/vercel-preview-db-setup.ts"], { env: clean as NodeJS.ProcessEnv, encoding: "utf8" as const, timeout: 240_000 });
}

function packageScriptsOrderIsRight() {
  const scripts = JSON.parse(fs.readFileSync("package.json", "utf8")).scripts as Record<string, string>;
  const build = scripts["vercel-build"];
  assert.ok(build, "vercel-build exists");
  assert.ok(build.indexOf("vercel-preview-db-setup") > -1 && build.indexOf("vercel-preview-db-setup") < build.indexOf("npm run build"), "setup runs before the build");
  assert.match(scripts.build, /assert-prod-db-guard/, "plain build keeps the guard and has no database step");
  assert.doesNotMatch(scripts.build, /migrate|seed/, "plain build is unchanged (no migrate or seed)");
}

async function processTests() {
  packageScriptsOrderIsRight();
  // Production: the real script exits 0 without touching anything (bogus URL would fail if it did).
  const production = spawnSetup({ VERCEL_ENV: "production", DATABASE_URL: "not-a-url" });
  assert.equal(production.status, 0, production.stderr);
  assert.match(production.stdout, /skipped/);
  // Preview with no list: exits 1, fail closed, prints no URL.
  const noList = spawnSetup({ VERCEL_ENV: "preview", GEOFIELDS_PREVIEW_DB_HOST: PREVIEW_HOST, DATABASE_URL: url(PREVIEW_POOLER), DATABASE_URL_UNPOOLED: url(PREVIEW_HOST) });
  assert.equal(noList.status, 1);
  assert.match(noList.stderr, /Fail closed/);
  assert.doesNotMatch(noList.stdout + noList.stderr, /postgres(ql)?:\/\/|synthetic-preview-secret-pw/);
  // Preview on a listed host: exits 1 before any connection.
  const listed = spawnSetup({ VERCEL_ENV: "preview", GEOFIELDS_PROD_DB_HOSTS: LIST, GEOFIELDS_PREVIEW_DB_HOST: PREVIEW_HOST, DATABASE_URL: url(PROD_POOLER), DATABASE_URL_UNPOOLED: url(PROD_HOST) });
  assert.equal(listed.status, 1);
  assert.match(listed.stderr, /production database host/);
  assert.doesNotMatch(listed.stdout + listed.stderr, /postgres(ql)?:\/\/|synthetic-preview-secret-pw/);
  assert.equal((listed.stdout + listed.stderr).includes(PROD_HOST), false, "no full prod host in the build log");
  // Preview without the expected host: exits 1 before any connection.
  const noHost = spawnSetup({ VERCEL_ENV: "preview", GEOFIELDS_PROD_DB_HOSTS: LIST, DATABASE_URL: url(PREVIEW_POOLER), DATABASE_URL_UNPOOLED: url(PREVIEW_HOST) });
  assert.equal(noHost.status, 1);
  assert.match(noHost.stderr, /GEOFIELDS_PREVIEW_DB_HOST is not set/);
}

async function realDatabaseTest() {
  const base = process.env.DATABASE_URL;
  assert.ok(base, "DATABASE_URL required for the real-database part");
  const adminUrl = new URL(base);
  assert.equal(adminUrl.hostname, "127.0.0.1", "throwaway local PG only");
  assert.match(adminUrl.pathname, /^\/geofields_gf5_/, "GF-5 throwaway database only");
  const name = "geofields_gf5_preview_setup_fresh";
  const admin = new PrismaClient({ datasourceUrl: base });
  await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
  const freshUrl = new URL(base);
  freshUrl.pathname = `/${name}`;
  const env = {
    // Vercel's build environment: NODE_ENV=production and VERCEL set. The seed's local-database guard used to refuse this (Dec 6 first Preview).
    NODE_ENV: "production",
    VERCEL: "1",
    VERCEL_ENV: "preview",
    GEOFIELDS_PROD_DB_HOSTS: LIST,
    GEOFIELDS_PREVIEW_DB_HOST: "127.0.0.1",
    DATABASE_URL: freshUrl.toString(),
    DATABASE_URL_UNPOOLED: freshUrl.toString(),
    SEED_DEFAULT_PASSWORD: SEED_PASSWORD
  };
  const count = async () => {
    const client = new PrismaClient({ datasourceUrl: freshUrl.toString() });
    try {
      const [row] = await client.$queryRaw<Array<{ users: number; migrations: number; firstUser: string | null }>>`
        SELECT (SELECT count(*)::int FROM "User") AS users,
               (SELECT count(*)::int FROM _prisma_migrations WHERE finished_at IS NOT NULL) AS migrations,
               (SELECT min(id) FROM "User") AS "firstUser"`;
      return row;
    } finally { await client.$disconnect(); }
  };
  try {
    // Production build on the empty database: does nothing (no tables).
    const skipped = spawnSetup({ ...env, VERCEL_ENV: "production" });
    assert.equal(skipped.status, 0, skipped.stderr);
    const check = new PrismaClient({ datasourceUrl: freshUrl.toString() });
    const [existing] = await check.$queryRaw<Array<{ n: number }>>`SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'`;
    await check.$disconnect();
    assert.equal(existing.n, 0, "production build left the empty database untouched");

    const first = spawnSetup(env);
    assert.equal(first.status, 0, `${first.stdout}\n${first.stderr}`);
    assert.match(first.stdout, /migrations applied/);
    assert.match(first.stdout, /synthetic seed applied/);
    assert.doesNotMatch(first.stdout + first.stderr, new RegExp(SEED_PASSWORD), "seed password never printed");
    assert.doesNotMatch(first.stdout + first.stderr, /postgres(ql)?:\/\//i, "no URL printed");
    const afterFirst = await count();
    assert.ok(afterFirst.users > 0, "seeded users");
    assert.ok(afterFirst.migrations > 0, "migrations applied");

    // Second run: idempotent. Migrations no-op, the seed is skipped, data untouched.
    const second = spawnSetup(env);
    assert.equal(second.status, 0, `${second.stdout}\n${second.stderr}`);
    assert.match(second.stdout, /seed skipped: the database already has/);
    assert.doesNotMatch(second.stdout, /synthetic seed applied/);
    assert.deepEqual(await count(), afterFirst);
  } finally {
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.$disconnect();
  }
}

async function main() {
  await unitTests();
  await processTests();
  await realDatabaseTest();
  console.log("Preview database setup checks passed: preview runs it, production skips it, prod hosts refused, missing list fails closed, seed idempotent.");
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
