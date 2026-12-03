// Per-request company context for the scoped Prisma client (spec multi-company.md section 2.2, layer 1).
// The context is entered once (phase 2: in the API guard and requirePageSession) and read by the
// extension in ./scoped-prisma.ts. No context = every scoped query throws (fail closed).
import { AsyncLocalStorage } from "node:async_hooks";

export class TenantScopeError extends Error {
  readonly code = "TENANT_SCOPE";
  constructor(message: string) {
    super(`[tenant-scope] ${message}`);
    this.name = "TenantScopeError";
  }
}

type CompanyContext = { readonly companyId: string };

const storage = new AsyncLocalStorage<CompanyContext>();
const COMPANY_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Run `fn` with `companyId` as the company for every scoped query (background work too, spec 2.3). */
export function runAsCompany<T>(companyId: string, fn: () => T): T {
  if (typeof companyId !== "string" || !COMPANY_ID_PATTERN.test(companyId)) {
    throw new TenantScopeError("runAsCompany needs a company id");
  }
  const current = storage.getStore();
  if (current && current.companyId !== companyId) {
    // No in-request company switching (spec 3.1): a nested call for another company is a bug.
    throw new TenantScopeError("already running as another company");
  }
  return storage.run(Object.freeze({ companyId }), fn);
}

/** The current company id, or undefined outside runAsCompany. */
export function currentCompanyId(): string | undefined {
  return storage.getStore()?.companyId;
}

/** The current company id; throws when there is no company context. */
export function requireCompanyId(what = "this query"): string {
  const companyId = currentCompanyId();
  if (!companyId) throw new TenantScopeError(`no company context for ${what}; wrap the work in runAsCompany()`);
  return companyId;
}

/** Company #1 (GeoFields). Fixed id from migration A. */
export const SINGLE_COMPANY_ID = "cmp_geofields";

/**
 * TRANSITIONAL (phase 1 only): the company for hand-written SQL and compound-unique lookups.
 * Returns the context company when there is one, otherwise company #1, which is what the
 * `@default("cmp_geofields")` column default already does for every unscoped write today.
 * Phase 2 (context entered in the API guard) changes the body to `return requireCompanyId(what)`
 * in the same release that drops the column default; arch:guard counts the call sites.
 */
export function transitionalCompanyId(what = "this query"): string {
  void what;
  return currentCompanyId() ?? SINGLE_COMPANY_ID;
}
