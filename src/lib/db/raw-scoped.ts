// Multi-company phase 2 (spec 2.3 / 6.4): the only way app code runs hand-written SQL. The caller writes the
// query with Prisma.sql and places `${company()}` (or `${company("alias")}`) where the tenant filter goes; the
// helper supplies `"companyId" = <current company>` from the request/run context, so the filter cannot name
// another company or be left out (no company() in the query = TenantScopeError before it runs). The scoped
// client then re-checks the SQL (filter text + bound company) as before. arch:guard refuses any other
// $queryRaw / $executeRaw in src/ outside src/lib/db/ (scripts/lib/raw-sql-guard.ts). RLS (phase 6) stays
// the database-side control.
import { Prisma } from "@prisma/client";

import { TenantScopeError, requireCompanyId } from "./company-context";
import type { ScopedDb } from "./scoped-types";

/** `"companyId" = <current company>`, or `"<alias>"."companyId" = …` for joins and CTEs. */
export type CompanyFilter = (alias?: string) => Prisma.Sql;

type RawCapable = Pick<ScopedDb, "$queryRaw" | "$executeRaw">;

const ALIAS = /^[A-Za-z_][A-Za-z0-9_]*$/;

// Prisma.Sql is a type-only export at runtime in Prisma 6; check its shape.
function isSql(value: unknown): value is Prisma.Sql {
  const v = value as { strings?: unknown; values?: unknown; sql?: unknown } | null;
  return typeof v === "object" && v !== null && Array.isArray(v.strings) && Array.isArray(v.values) && typeof v.sql === "string";
}

function buildScoped(label: string, build: (company: CompanyFilter) => Prisma.Sql): Prisma.Sql {
  const companyId = requireCompanyId(label);
  let used = 0;
  const company: CompanyFilter = (alias) => {
    if (alias !== undefined && !ALIAS.test(alias)) throw new TenantScopeError(`${label}: invalid table alias for the company filter`);
    used += 1;
    return Prisma.sql`${Prisma.raw(alias ? `"${alias}".` : "")}"companyId" = ${companyId}`;
  };
  const sql = build(company);
  if (!isSql(sql)) throw new TenantScopeError(`${label}: build the query with Prisma.sql`);
  if (used === 0 || !sql.values.includes(companyId)) {
    throw new TenantScopeError(`${label}: raw SQL must place \${company()} in its WHERE clause`);
  }
  return sql;
}

/** Company-filtered `$queryRaw`. */
// async: the (lazy) Prisma query is started here, in the caller's company context.
export async function rawScoped<T = unknown>(db: RawCapable, label: string, build: (company: CompanyFilter) => Prisma.Sql): Promise<T> {
  return await (db.$queryRaw as (query: Prisma.Sql) => Promise<T>)(buildScoped(label, build));
}

/** Company-filtered `$executeRaw`; resolves to the affected row count. */
export async function executeScoped(db: RawCapable, label: string, build: (company: CompanyFilter) => Prisma.Sql): Promise<number> {
  return await (db.$executeRaw as (query: Prisma.Sql) => Promise<number>)(buildScoped(label, build));
}
