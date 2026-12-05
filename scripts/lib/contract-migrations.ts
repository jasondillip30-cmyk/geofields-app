// Wave 1 contract step (Sentinel "Contract migrations 100300/100500 ship with Wave 1"), plus the Wave 2 rate-history step: the migrations that may only run AFTER the new app
// is live and smoked live in prisma/contract-migrations/, OUTSIDE prisma/migrations. `prisma migrate deploy` (the pre-deploy step) only reads
// prisma/migrations, so it can never apply them: that is the exclusion, by construction, with no flag to forget.
// scripts/migrate-contract.ts is the only way to apply them. Everything here fails closed: unknown option, wrong tree, unlisted host,
// a pending regular migration, a failed migration row, a second company, a stray row or a failed post-check each refuse (exit 1) and write nothing.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { PrismaClient } from "@prisma/client";

import { collectDatabaseTargets } from "../../src/lib/prod-db-guard";
import { assertBackfillTarget } from "./backfill-cli";

type Env = Record<string, string | undefined>;

export const CONTRACT_DIR = "prisma/contract-migrations";
export const VALIDATE_FKS = "20261203100300_mc_validate_composite_tenant_fks";
export const DROP_DEFAULT = "20261203100500_mc_drop_company_default";
/** Wave 2 dated rate history: drops the (projectId, itemCode) unique on ProjectBillingRateItem. Runs from the deployed tree after the rate-history code is live, after 100300 and 100500. */
export const RATE_HISTORY = "20261204180000_wave2_rate_history";
/** Exactly these three, in this order, with exactly these bytes (the same bytes a later `git mv` into prisma/migrations keeps, so the checksum matches). */
export const CONTRACT_MIGRATIONS = [
  { name: VALIDATE_FKS, sha256: "6692aa2a436c27f43bb5825d347196e7a651106805903badd71bf215d6193060" },
  { name: DROP_DEFAULT, sha256: "afa6d15a37fbb801865c7cb332864b5e5d549d2ac0ac073833485ee3e3c36db7" },
  { name: RATE_HISTORY, sha256: "c2da40e73ffaa4baf5198b79b2d86c4091d872fecfc91251c8c57bdded2a745a" }
] as const;
export const COMPANY_ONE = "cmp_geofields";
export const TENANT_TABLE_COUNT = 42;
/** 102 from the composite FK migration + 4 from the accounts expand migration. Update with intent when a migration adds one. */
export const EXPECTED_CFK_COUNT = 106;
/** Tables created AFTER the contract step's 42 (Wave 2 expand migrations). Their cfk_ rows are not part of EXPECTED_CFK_COUNT: the gate
 * must give the same answer whether such a migration was applied before the contract step (fresh test databases) or after it (production). */
export const POST_CONTRACT_CFK_TABLES = ["DrillingSummary", "SafetyHoursWorked"] as const;
/** Sentinel SF1: exclude post-contract tables by the owning table in the current schema, not by a constraint-name LIKE.
 * A spoof `cfk_DrillingSummary_*` on a contract-step table is still counted; a cfk on DrillingSummary is not, whatever it is called.
 * The G1 total stays 106 whether this expand migration ran before or after the contract step. */
export const CONTRACT_CFK_WHERE = [
  `conname LIKE 'cfk\\_%'`,
  `AND connamespace = (SELECT oid FROM pg_namespace WHERE nspname = current_schema())`,
  `AND NOT EXISTS (`,
  `  SELECT 1 FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace`,
  `  WHERE t.oid = conrelid AND n.nspname = current_schema()`,
  `  AND t.relname = ANY (ARRAY[${POST_CONTRACT_CFK_TABLES.map((t) => "'" + t.replace(/'/g, "''") + "'").join(", ")}])`,
  `)`
].join(" ");
export const CONFIRM_FLAG = "--confirm-new-app-live-and-smoked";

export type ContractMode = "check" | "apply" | "assert-excluded";
export type ContractFlags = { mode: ContractMode; allowProduction: boolean; confirmAppLive: boolean };

const KNOWN = new Set(["--check", "--apply", "--assert-excluded", "--allow-production", CONFIRM_FLAG]);

export function parseContractArgs(argv: readonly string[]): ContractFlags {
  for (const arg of argv) if (!KNOWN.has(arg)) throw new Error(`Unknown option ${JSON.stringify(arg)}. Options: ${[...KNOWN].join(", ")}.`);
  const modes = (["--check", "--apply", "--assert-excluded"] as const).filter((m) => argv.includes(m));
  if (modes.length > 1) throw new Error(`Choose one of ${modes.join(", ")}.`);
  // No mode = read-only check. Nothing is written without an explicit --apply.
  const mode: ContractMode = modes[0] === "--apply" ? "apply" : modes[0] === "--assert-excluded" ? "assert-excluded" : "check";
  return { mode, allowProduction: argv.includes("--allow-production"), confirmAppLive: argv.includes(CONFIRM_FLAG) };
}

/** Pre-deploy exclusion check (pure filesystem): neither contract migration may sit in prisma/migrations, or `migrate deploy` would apply it. */
export function assertContractExcluded(root = process.cwd()): void {
  const present = CONTRACT_MIGRATIONS.map((m) => m.name).filter((name) => fs.existsSync(path.join(root, "prisma/migrations", name)));
  if (present.length > 0) throw new Error(`Refused: ${present.join(", ")} found in prisma/migrations. They must stay in ${CONTRACT_DIR} so the pre-deploy \`prisma migrate deploy\` cannot apply them (100500 breaks the live app that still relies on the companyId default).`);
}

/** The contract dir holds exactly the three expected migrations, unmodified. Returns their names in apply order. */
export function loadContractTree(root = process.cwd()): string[] {
  const dir = path.join(root, CONTRACT_DIR);
  if (!fs.existsSync(dir)) throw new Error(`Refused: ${CONTRACT_DIR} is missing.`);
  const entries = fs.readdirSync(dir).sort();
  const expected = CONTRACT_MIGRATIONS.map((m) => m.name).sort();
  if (JSON.stringify(entries) !== JSON.stringify(expected)) throw new Error(`Refused: ${CONTRACT_DIR} must contain exactly ${expected.join(", ")} (found ${entries.join(", ") || "nothing"}).`);
  for (const m of CONTRACT_MIGRATIONS) {
    const files = fs.readdirSync(path.join(dir, m.name));
    if (files.length !== 1 || files[0] !== "migration.sql") throw new Error(`Refused: ${m.name} must hold only migration.sql.`);
    const sha = createHash("sha256").update(fs.readFileSync(path.join(dir, m.name, "migration.sql"))).digest("hex");
    if (sha !== m.sha256) throw new Error(`Refused: ${m.name}/migration.sql differs from the reviewed file (sha256 ${sha.slice(0, 12)}, expected ${m.sha256.slice(0, 12)}).`);
  }
  assertContractExcluded(root);
  return CONTRACT_MIGRATIONS.map((m) => m.name);
}

/**
 * Target rules. Always the backfill rules (a remote host must be listed in GEOFIELDS_PROD_DB_HOSTS; production needs --allow-production).
 * Plus: `apply` on a remote host needs --allow-production AND --confirm-new-app-live-and-smoked, and never a pooled (Neon -pooler) host.
 * A local disposable database needs neither flag.
 */
export function assertContractTarget(env: Env, flags: ContractFlags): { masked: string; local: boolean } {
  const target = assertBackfillTarget(env, { preflight: false, allowProduction: flags.allowProduction, verifyActiveStaff: false });
  const pooled = collectDatabaseTargets(env).some((t) => !t.isLocal && /-pooler(\.|$)/i.test(t.host));
  if (pooled) throw new Error("Refused: DATABASE_URL points at a pooled (-pooler) host. Use the unpooled (direct) URL for DDL.");
  if (flags.mode === "apply" && !target.local) {
    if (!flags.allowProduction) throw new Error("Refused: applying to a remote database needs --allow-production (and Jason's approval on the day).");
    if (!flags.confirmAppLive) throw new Error(`Refused: ${CONFIRM_FLAG} is required. Only pass it after the new app is live, the smoke passed, and gate G2 is green. 100500 breaks the old app.`);
  }
  return { masked: target.masked, local: target.local };
}

/** The tables 100500 drops the default on, read from the reviewed SQL itself (tables created later, e.g. by the accounts migrations, never had a default). */
export function contractTenantTables(root = process.cwd()): string[] {
  const sql = fs.readFileSync(path.join(root, CONTRACT_DIR, DROP_DEFAULT, "migration.sql"), "utf8");
  const tables = [...sql.matchAll(/^ALTER TABLE "([A-Za-z]+)" ALTER COLUMN "companyId" DROP DEFAULT;$/gm)].map((m) => m[1]);
  if (tables.length !== TENANT_TABLE_COUNT || new Set(tables).size !== tables.length) throw new Error(`Refused: expected ${TENANT_TABLE_COUNT} distinct tables in ${DROP_DEFAULT}, found ${tables.length}.`);
  return tables;
}

export type GateResult = { gate: string; ok: boolean; detail: string };
type Row<T> = Array<T>;

async function count(db: PrismaClient, sql: string, ...args: unknown[]): Promise<number> {
  const rows = await db.$queryRawUnsafe<Row<{ n: bigint | number }>>(sql, ...args);
  return Number(rows[0]?.n ?? 0);
}

/** One `SELECT` per unvalidated composite FK: child rows whose parent is missing in the same company (what VALIDATE would trip on). */
export async function countCfkMismatches(db: PrismaClient): Promise<number> {
  const fks = await db.$queryRawUnsafe<Row<{ child: string; parent: string; cols: string[]; refcols: string[] }>>(`
    SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent,
      ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY k(n, o) JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = k.n ORDER BY k.o) AS cols,
      ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY k(n, o) JOIN pg_attribute a ON a.attrelid = c.confrelid AND a.attnum = k.n ORDER BY k.o) AS refcols
    FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE n.nspname = current_schema() AND c.contype = 'f' AND c.conname LIKE 'cfk\\_%' AND NOT c.convalidated ORDER BY c.conname`);
  const q = (id: string) => `"${id.replace(/"/g, '""')}"`;
  let bad = 0;
  for (const fk of fks) {
    const notNull = fk.cols.map((c) => `c.${q(c)} IS NOT NULL`).join(" AND ");
    const match = fk.cols.map((c, i) => `p.${q(fk.refcols[i])} = c.${q(c)}`).join(" AND ");
    bad += await count(db, `SELECT count(*) AS n FROM ${fk.child} c WHERE ${notNull} AND NOT EXISTS (SELECT 1 FROM ${fk.parent} p WHERE ${match})`);
  }
  return bad;
}

/**
 * Read-only gates (Sentinel G0, G1, G2, G3), evaluated inside a READ ONLY transaction. `root` supplies the list of regular migrations
 * that must already be applied (the pre-deploy step must have run first).
 */
export async function evaluateGates(db: PrismaClient, root = process.cwd()): Promise<{ gates: GateResult[]; pending: string[] }> {
  return db.$transaction(async (tx) => {
    await tx.$executeRawUnsafe("SET TRANSACTION READ ONLY");
    const c = tx as unknown as PrismaClient;
    const gates: GateResult[] = [];
    const add = (gate: string, ok: boolean, detail: string) => gates.push({ gate, ok, detail });

    // A row that never finished and was not resolved is a failed migration (Prisma P3009). A row resolved with --rolled-back is history: the re-run adds a new row.
    const failed = await count(c, `SELECT count(*) AS n FROM "_prisma_migrations" WHERE finished_at IS NULL AND rolled_back_at IS NULL`);
    add("G0 no failed unresolved migration row", failed === 0, `${failed} row(s)`);

    const applied = new Set((await c.$queryRawUnsafe<Row<{ migration_name: string }>>(`SELECT migration_name FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`)).map((r) => r.migration_name));
    const regular = fs.readdirSync(path.join(root, "prisma/migrations")).filter((n) => /^\d{14}_/.test(n)).sort();
    const missing = regular.filter((n) => !applied.has(n));
    add("P pre-deploy done: every prisma/migrations entry is applied", missing.length === 0, missing.length ? `missing ${missing.join(", ")}` : `${regular.length} applied`);

    const pending = CONTRACT_MIGRATIONS.map((m) => m.name).filter((n) => !applied.has(n));
    const needFks = pending.includes(VALIDATE_FKS);
    const needDrop = pending.includes(DROP_DEFAULT);

    const accountless = await count(c, `SELECT count(*) AS n FROM "User" WHERE "accountId" IS NULL`);
    add("G3 accounts backfill done (User.accountId set everywhere)", accountless === 0, `${accountless} user(s) without an account`);

    const cfk = await c.$queryRawUnsafe<Row<{ unvalidated: bigint; total: bigint }>>(`SELECT count(*) FILTER (WHERE NOT convalidated) AS unvalidated, count(*) AS total FROM pg_constraint WHERE ${CONTRACT_CFK_WHERE}`);
    const total = Number(cfk[0].total);
    add("G1 composite FK count", total === EXPECTED_CFK_COUNT, `${total} (expected ${EXPECTED_CFK_COUNT})`);
    if (needFks) {
      const mismatches = await countCfkMismatches(c);
      add("G1 no child row without its same-company parent", mismatches === 0, `${mismatches} mismatch(es)`);
    } else {
      add("G1 composite FKs validated", Number(cfk[0].unvalidated) === 0, `${Number(cfk[0].unvalidated)} unvalidated`);
    }

    const companies = await c.$queryRawUnsafe<Row<{ id: string }>>(`SELECT id FROM "Company"`);
    add("G2 exactly one company, cmp_geofields", companies.length === 1 && companies[0].id === COMPANY_ONE, `${companies.length} company row(s)`);
    const tenant = contractTenantTables(root);
    const allCols = await c.$queryRawUnsafe<Row<{ table_name: string; is_nullable: string; column_default: string | null }>>(
      `SELECT c.table_name, c.is_nullable, c.column_default FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE' WHERE c.table_schema = current_schema() AND c.column_name = 'companyId' ORDER BY 1`);
    const cols = allCols.filter((r) => tenant.includes(r.table_name));
    add(`G2 ${TENANT_TABLE_COUNT} tenant companyId columns, all NOT NULL`, cols.length === TENANT_TABLE_COUNT && cols.every((r) => r.is_nullable === "NO"), `${cols.length} columns, ${cols.filter((r) => r.is_nullable !== "NO").length} nullable`);
    const withDefault = cols.filter((r) => r.column_default !== null);
    if (needDrop) {
      add(`G2 the default is still in place on all ${TENANT_TABLE_COUNT} (nothing dropped it yet)`, withDefault.length === TENANT_TABLE_COUNT && withDefault.every((r) => String(r.column_default).includes(COMPANY_ONE)), `${withDefault.length} with a ${COMPANY_ONE} default`);
    } else {
      add(`G2 default gone on all ${TENANT_TABLE_COUNT}`, withDefault.length === 0, `${withDefault.length} still have a default`);
    }
    if (needDrop) {
      let strays = 0;
      const stray: string[] = [];
      for (const r of allCols) {
        const n = await count(c, `SELECT count(*) AS n FROM "${r.table_name.replace(/"/g, '""')}" WHERE "companyId" <> $1`, COMPANY_ONE);
        if (n > 0) { strays += n; stray.push(r.table_name); }
      }
      add("G2 no tenant row outside cmp_geofields", strays === 0, strays ? `${strays} row(s) in ${stray.join(", ")}` : "0 rows");
    }
    return { gates, pending };
  });
}

/** Apply the pending contract migrations in order through `prisma migrate deploy` on a temp tree (migrations + contract), so Prisma records them normally. */
export function applyContractTree(url: string, root = process.cwd(), run: typeof execFileSync = execFileSync): string {
  loadContractTree(root);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "contract-migrations-"));
  try {
    fs.mkdirSync(path.join(dir, "migrations"));
    fs.cpSync(path.join(root, "prisma/migrations"), path.join(dir, "migrations"), { recursive: true });
    fs.cpSync(path.join(root, CONTRACT_DIR), path.join(dir, "migrations"), { recursive: true });
    fs.writeFileSync(path.join(dir, "schema.prisma"), 'datasource db {\n  provider = "postgresql"\n  url      = env("DATABASE_URL")\n}\n');
    return String(run(path.join(root, "node_modules/.bin/prisma"), ["migrate", "deploy", "--schema", path.join(dir, "schema.prisma")], {
      cwd: root, env: { ...process.env, DATABASE_URL: url, PRISMA_HIDE_UPDATE_MESSAGE: "1" }, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"]
    }));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

export type ContractResult = { exitCode: number; output: Record<string, unknown> };

export async function runContract(db: PrismaClient, argv: readonly string[], env: Env, options: { root?: string; log?: (line: string) => void } = {}): Promise<ContractResult> {
  const root = options.root ?? process.cwd();
  const log = options.log ?? ((line: string) => console.error(line));
  const flags = parseContractArgs(argv);
  if (flags.mode === "assert-excluded") { assertContractExcluded(root); return { exitCode: 0, output: { excluded: true } }; }
  const target = assertContractTarget(env, flags);
  loadContractTree(root);
  const { gates, pending } = await evaluateGates(db, root);
  for (const g of gates) log(`${g.ok ? "PASS" : "FAIL"} ${g.gate}: ${g.detail}`);
  const blocked = gates.filter((g) => !g.ok);
  const output: Record<string, unknown> = { target: target.masked, mode: flags.mode, pending, gates };
  if (blocked.length > 0) return { exitCode: 1, output: { ...output, result: "refused: a gate failed, nothing was written" } };
  if (pending.length === 0) return { exitCode: 0, output: { ...output, result: "already applied, nothing to do" } };
  if (flags.mode === "check") return { exitCode: 0, output: { ...output, result: "gates green; re-run with --apply to apply the pending migrations" } };

  log(`applying ${pending.join(", ")}`);
  const url = env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set.");
  applyContractTree(url, root);
  const after = await evaluateGates(db, root);
  for (const g of after.gates) log(`${g.ok ? "PASS" : "FAIL"} (after) ${g.gate}: ${g.detail}`);
  const bad = after.gates.filter((g) => !g.ok);
  if (after.pending.length > 0 || bad.length > 0) {
    return { exitCode: 1, output: { ...output, after: after.gates, result: `post-check failed; if inserts fail with 23502 run prisma/rollback/${DROP_DEFAULT}.down.sql at once` } };
  }
  return { exitCode: 0, output: { ...output, after: after.gates, result: "applied", applied: pending } };
}
