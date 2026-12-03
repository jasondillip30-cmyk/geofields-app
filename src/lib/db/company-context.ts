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

/**
 * Two kinds of context:
 * - "run": entered by runAsCompany(id, fn) for exactly the duration of fn (scripts, seeds, background work);
 * - "request": entered by the API guard / page session (enterRequestCompanyContext) at the start of a
 *   request and bound to the session's company once the session has been checked against the DB
 *   (bindRequestCompany). Until it is bound, scoped queries throw.
 */
type RunContext = { readonly kind: "run"; readonly companyId: string };
type RequestContext = { readonly kind: "request"; readonly runCompanyId: string | undefined; companyId: string | undefined };
type CompanyContext = RunContext | RequestContext;

const storage = new AsyncLocalStorage<CompanyContext>();
const COMPANY_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Run `fn` with `companyId` as the company for every scoped query (background work too, spec 2.3). */
export function runAsCompany<T>(companyId: string, fn: () => T): T {
  if (typeof companyId !== "string" || !COMPANY_ID_PATTERN.test(companyId)) {
    throw new TenantScopeError("runAsCompany needs a company id");
  }
  const current = storage.getStore();
  const outer = current?.kind === "request" ? current.companyId ?? current.runCompanyId : current?.companyId;
  if (outer && outer !== companyId) {
    // No in-request company switching (spec 3.1): a nested call for another company is a bug.
    throw new TenantScopeError("already running as another company");
  }
  return storage.run(Object.freeze({ kind: "run" as const, companyId }), fn);
}

/**
 * Called as the FIRST, synchronous statement of every session entry point (API guard, page session).
 * `enterWith` in the synchronous part of the call puts a fresh, unbound request context on the
 * caller's async context, so the rest of the route handler (after its `await`) sees it. Each call
 * makes a new context; a context left over from an earlier request in the same async chain (only
 * possible in tests that call handlers in sequence) is replaced, never reused. Inside runAsCompany
 * (scripts/tests) the run company is kept as the starting value and a different session company throws.
 */
export function enterRequestCompanyContext(): void {
  const current = storage.getStore();
  const runCompanyId = current?.kind === "run" ? current.companyId : current?.kind === "request" ? current.runCompanyId : undefined;
  storage.enterWith({ kind: "request", runCompanyId, companyId: runCompanyId });
}

/** Binds the current request context to the checked session's company. Rebinding to another company throws. */
export function bindRequestCompany(companyId: string): void {
  if (typeof companyId !== "string" || !COMPANY_ID_PATTERN.test(companyId)) throw new TenantScopeError("bindRequestCompany needs a company id");
  const current = storage.getStore();
  if (!current) return; // called outside a request entry point (e.g. a unit test of the resolver): nothing to bind
  if (current.kind === "run") {
    if (current.companyId !== companyId) throw new TenantScopeError("already running as another company");
    return;
  }
  if (current.runCompanyId && current.runCompanyId !== companyId) throw new TenantScopeError("already running as another company");
  if (current.companyId && current.companyId !== companyId) throw new TenantScopeError("request is already bound to another company");
  current.companyId = companyId;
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
