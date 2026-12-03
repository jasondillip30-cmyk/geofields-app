// Sentinel F7: static guard (no DB) for the SQL-only composite tenant FKs (cfk_*).
// - B2's list must equal the tenant -> tenant relations in schema.prisma (a new relation needs a cfk_ row
//   in a new migration, and a stale row must go);
// - no migration after B2 may drop a cfk_* constraint (prisma migrate dev proposes exactly that);
// - no migration after B1 may (re)add the transitional DEFAULT 'cmp_geofields'.
import fs from "node:fs";
import path from "node:path";

import { GLOBAL_MODELS, parseModels } from "./tenant-schema-guard";

export const CFK_MIGRATION = "20261203100200_mc_composite_tenant_fks";
export const BACKFILL_MIGRATION = "20261203100100_mc_company_backfill_not_null";
const ADD_CFK_IN_LATER_MIGRATION = /\('(\w+)',\s*'(\w+)',\s*'(\w+)'\)/g;

export type Cfk = { child: string; col: string; parent: string };
const key = (c: Cfk) => `${c.child}.${c.col} -> ${c.parent}`;

const CFK_VALUES_BLOCK = /FROM\s*\(\s*VALUES([\s\S]*?)\)\s*AS\s+v\s*\(\s*child\s*,\s*col\s*,\s*parent\s*\)/gi;

/** The ('Child', 'col', 'Parent') rows of the cfk VALUES blocks (other quoted triples, e.g. enum labels, are ignored). */
export function parseCfkMigration(sql: string): Cfk[] {
  const out: Cfk[] = [];
  const blocks = [...sql.matchAll(CFK_VALUES_BLOCK)];
  if (blocks.length === 0) return [...sql.matchAll(ADD_CFK_IN_LATER_MIGRATION)].map((m) => ({ child: m[1], col: m[2], parent: m[3] }));
  for (const block of blocks) {
    for (const m of block[1].matchAll(ADD_CFK_IN_LATER_MIGRATION)) out.push({ child: m[1], col: m[2], parent: m[3] });
  }
  return out;
}

export function tenantRelationsFromSchema(schema: string): Cfk[] {
  const models = parseModels(schema);
  const globals = new Set<string>(GLOBAL_MODELS);
  const tenant = new Set(models.map((m) => m.name).filter((n) => !globals.has(n)));
  const out: Cfk[] = [];
  for (const model of models) {
    if (!tenant.has(model.name)) continue;
    for (const line of model.body.split("\n")) {
      const m = line.match(/^\s+\w+\s+(\w+)\??\s+@relation\((.*)\)/);
      if (!m || !tenant.has(m[1])) continue;
      const fields = m[2].match(/fields:\s*\[([^\]]+)\]/);
      if (!fields) continue; // back-relation side
      const cols = fields[1].split(",").map((c) => c.trim());
      if (cols.length !== 1 || cols[0] === "companyId") continue;
      // Use the database column name when the scalar field is @map-ped (e.g. Expense.enteredByUserId).
      const scalar = model.body.match(new RegExp(`^\\s+${cols[0]}\\s+\\w+\\??[^\\n]*@map\\("(\\w+)"\\)`, "m"));
      out.push({ child: model.name, col: scalar ? scalar[1] : cols[0], parent: m[1] });
    }
  }
  return out;
}

export function checkCfk(schema: string, migrations: Array<{ name: string; sql: string }>) {
  const failures: string[] = [];
  const b2 = migrations.find((m) => m.name === CFK_MIGRATION);
  if (!b2) return [`missing migration ${CFK_MIGRATION}`];
  const listed = new Set(parseCfkMigration(b2.sql).map(key));
  // Later migrations may add more cfk_ rows using the same ('Child', 'col', 'Parent') VALUES form.
  for (const m of migrations) if (m.name > CFK_MIGRATION && /cfk_/.test(m.sql)) for (const c of parseCfkMigration(m.sql)) listed.add(key(c));
  const wanted = new Set(tenantRelationsFromSchema(schema).map(key));
  for (const k of wanted) if (!listed.has(k)) failures.push(`tenant relation ${k} has no composite cfk_ FK in a migration`);
  for (const k of listed) if (!wanted.has(k)) failures.push(`cfk_ FK ${k} has no matching relation in schema.prisma`);
  for (const m of migrations) {
    if (m.name > CFK_MIGRATION && /DROP\s+CONSTRAINT\s+(IF\s+EXISTS\s+)?"?cfk_/i.test(m.sql)) {
      failures.push(`${m.name}: drops a cfk_* composite FK (prisma migrate dev proposes this; remove those lines)`);
    }
    if (m.name > BACKFILL_MIGRATION && /DEFAULT\s+'cmp_geofields'/i.test(m.sql)) {
      failures.push(`${m.name}: adds DEFAULT 'cmp_geofields' (the transitional default must only ever be removed)`);
    }
  }
  return failures;
}

export function checkRepoCfk(root = process.cwd()) {
  const dir = path.join(root, "prisma/migrations");
  const migrations = fs.readdirSync(dir).filter((n) => /^\d{14}_/.test(n)).sort()
    .map((name) => ({ name, sql: fs.readFileSync(path.join(dir, name, "migration.sql"), "utf8") }));
  const result = checkCfk(fs.readFileSync(path.join(root, "prisma/schema.prisma"), "utf8"), migrations);
  return { failures: result, count: tenantRelationsFromSchema(fs.readFileSync(path.join(root, "prisma/schema.prisma"), "utf8")).length };
}
