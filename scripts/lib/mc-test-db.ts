// Multi-company test helpers. Local disposable Postgres only (127.0.0.1, database geofields_mc_*), synthetic data only.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

export function assertMcTestDatabaseUrl(raw = process.env.DATABASE_URL) {
  assert.equal(process.env.GEOFIELDS_MC_TEST, "1", "Set GEOFIELDS_MC_TEST=1 to confirm the disposable DB.");
  const url = new URL(raw || "http://invalid");
  assert.equal(url.protocol, "postgresql:");
  assert.equal(url.hostname, "127.0.0.1", "multi-company tests run on 127.0.0.1 only");
  assert.match(url.port, /^[0-9]+$/);
  assert.match(url.pathname, /^\/geofields_mc_[a-z0-9_]+$/, "database name must start with geofields_mc_");
  assert.equal(url.search, "");
  return url;
}

/** Drop and create a sibling scratch database on the same local server; returns its URL. */
export async function createScratchDb(suffix: string) {
  const base = assertMcTestDatabaseUrl();
  assert.match(suffix, /^[a-z0-9_]+$/);
  const name = (base.pathname.slice(1) + "_" + suffix).slice(0, 60);
  const admin = new PrismaClient({ datasourceUrl: base.toString() });
  try {
    await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
    await admin.$executeRawUnsafe(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.$disconnect();
  }
  const url = new URL(base.toString());
  url.pathname = "/" + name;
  return { name, url: url.toString(), drop: async () => {
    const a = new PrismaClient({ datasourceUrl: base.toString() });
    try { await a.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`); } finally { await a.$disconnect(); }
  } };
}

const PRISMA_BIN = path.join(process.cwd(), "node_modules/.bin/prisma");

function prismaCli(args: string[], url: string) {
  return execFileSync(PRISMA_BIN, args, {
    cwd: process.cwd(),
    env: { ...process.env, DATABASE_URL: url, PRISMA_HIDE_UPDATE_MESSAGE: "1" },
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"]
  });
}

export const MC_MIGRATION_PREFIX = "20261203";

/** Apply repository migrations to `url`. `filter` picks which migration folders are included. */
export function migrateDeploy(url: string, filter: (name: string) => boolean = () => true) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-migrations-"));
  try {
    fs.mkdirSync(path.join(dir, "migrations"));
    const src = path.join(process.cwd(), "prisma/migrations");
    for (const entry of fs.readdirSync(src)) {
      const full = path.join(src, entry);
      if (fs.statSync(full).isDirectory() ? filter(entry) : entry === "migration_lock.toml") {
        fs.cpSync(full, path.join(dir, "migrations", entry), { recursive: true });
      }
    }
    fs.writeFileSync(
      path.join(dir, "schema.prisma"),
      'datasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\n'
    );
    return prismaCli(["migrate", "deploy", "--schema", path.join(dir, "schema.prisma")], url);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Mark a failed migration as rolled back (runbook step after a lock timeout). */
export function migrateResolveRolledBack(url: string, name: string) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mc-resolve-"));
  try {
    fs.cpSync(path.join(process.cwd(), "prisma/migrations"), path.join(dir, "migrations"), { recursive: true });
    fs.writeFileSync(path.join(dir, "schema.prisma"), 'datasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\n');
    return prismaCli(["migrate", "resolve", "--rolled-back", name, "--schema", path.join(dir, "schema.prisma")], url);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Run a multi-statement SQL file (e.g. a migration a second time). */
export function executeSqlFile(url: string, file: string) {
  return prismaCli(["db", "execute", "--file", file, "--url", url], url);
}

/** Exit code of `prisma migrate diff` between the live DB and schema.prisma, plus the SQL it would run. */
export function schemaDrift(url: string) {
  try {
    prismaCli(["migrate", "diff", "--from-url", url, "--to-schema-datamodel", "prisma/schema.prisma", "--exit-code"], url);
    return { drift: false, script: "" };
  } catch {
    const script = prismaCli(["migrate", "diff", "--from-url", url, "--to-schema-datamodel", "prisma/schema.prisma", "--script"], url);
    return { drift: true, script };
  }
}

export async function listAppTables(db: PrismaClient) {
  const rows = await db.$queryRawUnsafe<Array<{ table_name: string }>>(
    `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_type = 'BASE TABLE' AND table_name <> '_prisma_migrations' ORDER BY table_name`
  );
  return rows.map((row) => row.table_name);
}

type Column = { column_name: string; udt_name: string; data_type: string; is_nullable: string; column_default: string | null };
type ForeignKey = { table: string; columns: string[]; refTable: string; refColumns: string[] };

export async function listForeignKeys(db: PrismaClient): Promise<ForeignKey[]> {
  const rows = await db.$queryRawUnsafe<Array<{ tbl: string; cols: string[]; reftbl: string; refcols: string[] }>>(`
    SELECT c.conrelid::regclass::text AS tbl, c.confrelid::regclass::text AS reftbl,
      ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(n, o) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n ORDER BY k.o) AS cols,
      ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(n, o) JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.n ORDER BY k.o) AS refcols
    FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE c.contype = 'f' AND n.nspname = 'public'`);
  const unq = (s: string) => s.replace(/^"|"$/g, "");
  return rows.map((r) => ({ table: unq(r.tbl), columns: r.cols, refTable: unq(r.reftbl), refColumns: r.refcols }));
}

/**
 * Generic synthetic seeder: inserts `rowsPerTable` rows into every application table, parents first,
 * filling every FK column (required and optional) with a parent row so relations are populated.
 * Values are synthetic ("<prefix>-<table>-<column>-<n>"). Columns named companyId are left to their default
 * (or NULL before the backfill) unless `companyId` is given.
 */
export async function seedSyntheticRows(db: PrismaClient, options: { rowsPerTable?: number; companyId?: string; skipTables?: string[]; prefix?: string } = {}) {
  const rowsPerTable = options.rowsPerTable ?? 2;
  const prefix = options.prefix ?? "mc";
  assert.match(prefix, /^[a-z0-9]+$/);
  // Global tables (Company, account tables) are not tenant data: not seeded here.
  const skip = new Set(["Company", "Account", "AccountIdentity", "AccountRecoveryCode", "AccountToken", "LoginSession", "AccountEvent", ...(options.skipTables ?? [])]);
  const tables = (await listAppTables(db)).filter((t) => !skip.has(t));
  const fks = (await listForeignKeys(db)).filter((fk) => fk.columns.length === 1 || !fk.columns.includes("companyId"));
  const singleFks = fks.filter((fk) => fk.columns.length === 1 && fk.refTable !== "Company");
  // Topological order on FKs (ignore self references).
  // A cycle through a nullable FK (User.inviteId <-> UserInvite.createdById) is broken by ordering on the
  // required FKs only for the tables stuck in it; their optional FK then stays NULL when the parent comes later.
  const nullable = new Set((await db.$queryRawUnsafe<Array<{ t: string; c: string }>>(
    `SELECT table_name AS t, column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND is_nullable = 'YES'`)).map((r) => `${r.t}.${r.c}`));
  const depsOf = (t: string, requiredOnly: boolean) => new Set(singleFks.filter((f) => f.table === t && f.refTable !== t && tables.includes(f.refTable)
    && !(requiredOnly && nullable.has(`${t}.${f.columns[0]}`))).map((f) => f.refTable));
  const deps = new Map(tables.map((t) => [t, depsOf(t, false)]));
  const requiredDeps = new Map(tables.map((t) => [t, depsOf(t, true)]));
  const ordered: string[] = [];
  while (ordered.length < tables.length) {
    let ready = tables.filter((t) => !ordered.includes(t) && [...deps.get(t)!].every((d) => ordered.includes(d)));
    if (ready.length === 0) ready = tables.filter((t) => !ordered.includes(t) && [...requiredDeps.get(t)!].every((d) => ordered.includes(d))).slice(0, 1);
    assert.ok(ready.length > 0, "FK cycle in synthetic seeder: " + tables.filter((t) => !ordered.includes(t)).join(","));
    ordered.push(...ready);
  }
  const enumFirst = new Map(
    (await db.$queryRawUnsafe<Array<{ typname: string; label: string }>>(
      `SELECT DISTINCT ON (t.typname) t.typname, e.enumlabel AS label FROM pg_type t JOIN pg_enum e ON e.enumtypid = t.oid ORDER BY t.typname, e.enumsortorder`
    )).map((r) => [r.typname, r.label])
  );
  const ids = new Map<string, string[]>();
  let inserted = 0;
  for (const table of ordered) {
    const cols = await db.$queryRawUnsafe<Column[]>(
      `SELECT column_name, udt_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 ORDER BY ordinal_position`,
      table
    );
    const tableFks = singleFks.filter((f) => f.table === table && f.refTable !== table);
    const made: string[] = [];
    for (let n = 1; n <= rowsPerTable; n++) {
      // First try with every FK filled; if a CHECK constraint (e.g. "single operational link") refuses it,
      // retry with only the required FKs.
      for (const fillOptionalFks of [true, false]) {
      const names: string[] = [];
      const values: string[] = [];
      const casts: string[] = [];
      for (const col of cols) {
        const name = col.column_name;
        const fk = tableFks.find((f) => f.columns[0] === name);
        let value: string | null = null;
        if (name === "companyId") value = options.companyId ?? null;
        else if (table === "InvoiceRequest" && name === "status") value = n === 1 ? "open" : "paid"; // unique: one open request per company (set before the column default would skip this)
        else if (fk && (fillOptionalFks || col.is_nullable === "NO")) value = (ids.get(fk.refTable) ?? [])[n - 1] ?? (ids.get(fk.refTable) ?? [])[0] ?? null;
        else if (fk) value = null;
        else if (col.is_nullable === "YES" || col.column_default !== null) value = null;
        else if (col.data_type === "ARRAY") value = "{}";
        else if (table === "JoinLink" && name === "role") value = "FIELD"; // DB CHECK: never ADMIN or MANAGER
        else if (table === "CostVisibilitySetting" && name === "role") value = ["ADMIN", "MANAGER", "OFFICE", "STAFF", "MECHANIC", "FIELD"][(n - 1) % 6]; // unique per company + role
        else if (table === "CostVisibilitySetting" && name === "visible") value = "true"; // keep costs visible: seeded rows must not hide costs from later route checks
        else if (col.data_type === "USER-DEFINED") value = enumFirst.get(col.udt_name) ?? null;
        else if (["int2", "int4", "int8", "float4", "float8", "numeric"].includes(col.udt_name)) value = String(n);
        else if (col.udt_name === "bool") value = "false";
        else if (col.udt_name.startsWith("timestamp") || col.udt_name === "date") value = new Date(Date.UTC(2026, 0, n)).toISOString();
        else if (col.udt_name === "jsonb" || col.udt_name === "json") value = "{}";
        else if (name === "email") value = `${prefix}-${table}-${name}-${n}`.toLowerCase().slice(0, 190); // normalised-email CHECKs
        else value = `${prefix}-${table}-${name}-${n}`.slice(0, 190);
        if (value === null) continue;
        names.push(`"${name}"`);
        values.push(value);
        casts.push(`$${values.length}::"${col.udt_name}"`);
      }
      const idCol = cols.some((c) => c.column_name === "id") ? "id" : null;
      const sql = `INSERT INTO "${table}" (${names.join(", ")}) VALUES (${casts.join(", ")})` + (idCol ? ` RETURNING "id"` : "");
      let result: Array<{ id: string }>;
      try {
        result = idCol
          ? await db.$queryRawUnsafe<Array<{ id: string }>>(sql, ...values)
          : (await db.$executeRawUnsafe(sql, ...values), []);
      } catch (error) {
        if (fillOptionalFks && /23514|check constraint/.test(String(error))) continue;
        throw error;
      }
      if (result[0]) made.push(result[0].id);
      inserted++;
      break;
      }
    }
    ids.set(table, made);
  }
  return { tables: ordered, inserted, ids };
}
