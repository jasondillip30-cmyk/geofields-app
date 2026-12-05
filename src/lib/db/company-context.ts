// Per-request company context for the scoped Prisma client (spec multi-company.md section 2.2, layer 1).
// Every route handler and DB-reading page is wrapped in withCompanyRequest (enforced by arch:guard,
// scripts/lib/route-entry-guard.ts): AsyncLocalStorage.run gives each request its own fresh, unbound
// context that ends with the handler, so nothing carries over to the next request on the connection.
// The guard (API guard / requirePageSession) binds it to the checked session's company. The extension
// in ./scoped-prisma.ts reads it. No context, or an unbound one = every scoped query throws (fail closed).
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
type RequestContext = {
  readonly kind: "request";
  readonly runCompanyId: string | undefined;
  /** true when created by withCompanyRequest (AsyncLocalStorage.run, ends with the handler). */
  readonly scoped: boolean;
  companyId: string | undefined;
};
type CompanyContext = RunContext | RequestContext;

// One store per process even if Next.js bundles this module into more than one layer (Sentinel F7):
// a second copy would otherwise see no context and throw.
const STORAGE_KEY = Symbol.for("geofields.companyContext.v1");
const storage: AsyncLocalStorage<CompanyContext> = ((globalThis as Record<symbol, unknown>)[STORAGE_KEY] ??=
  new AsyncLocalStorage<CompanyContext>()) as AsyncLocalStorage<CompanyContext>;
const COMPANY_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Accepting an invite or a join link (spec 3.3) is account-level work: the target company comes from the token, not
 * from the session, and the person may be signed in to another company at the time. Runs `fn` for `companyId`
 * outside the request's company context, so a session bound to company C does not make the join to company A a
 * nested-company error (found in block 4: a member of another company got a 500 on accept). Only
 * src/lib/auth/accounts/joining.ts calls this.
 */
export function runAsJoiningCompany<T>(companyId: string, fn: () => T): T {
  return storage.exit(() => runAsCompany(companyId, fn));
}

/**
 * Self-serve company creation (spec 3.3 item 5 / 3.6): the creator may be signed in to another company, and the new
 * company does not exist yet when the request starts. Runs `fn` for the NEW company only, outside the request's
 * company context (same mechanics as runAsJoiningCompany), so nothing of the caller's current company can be read
 * or written inside it. Only src/lib/auth/accounts/company-create.ts calls this.
 */
export function runAsNewCompany<T>(companyId: string, fn: () => T): T {
  return storage.exit(() => runAsCompany(companyId, fn));
}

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
  return storage.run(Object.freeze({ kind: "run" as const, companyId }), () => {
    const result = fn();
    // Prisma queries are lazy: they start on the first .then. Start a returned query here, inside the
    // context; otherwise `runAsCompany(id, () => prisma.x.findMany())` would run it with no company.
    if (result !== null && typeof result === "object" && typeof (result as { then?: unknown }).then === "function") {
      return (result as unknown as PromiseLike<unknown>).then((value) => value) as T;
    }
    return result;
  });
}

function freshRequestContext(scoped: boolean): RequestContext {
  const current = storage.getStore();
  // Only a surrounding runAsCompany (scripts/tests) carries over; an earlier request's binding never does.
  const runCompanyId = current?.kind === "run" ? current.companyId : current?.kind === "request" ? current.runCompanyId : undefined;
  return { kind: "request", runCompanyId, scoped, companyId: runCompanyId };
}

/**
 * Wraps a route handler or a DB-reading page: each call runs in its own fresh, unbound request context
 * (AsyncLocalStorage.run), which ends when the handler's work ends. Required on every exported handler
 * of src/app/**\/route.ts and on those pages (arch:guard).
 */
export function withCompanyRequest<A extends unknown[], R>(handler: (...args: A) => R): (...args: A) => R {
  return (...args: A) => storage.run(freshRequestContext(true), () => handler(...args));
}

/**
 * Called as the FIRST, synchronous statement of every session entry point (API guard, page session).
 * Inside withCompanyRequest it keeps that request's context (nothing to do). Outside one (a test or
 * script calling a guard or handler body directly) it falls back to `enterWith` a fresh, unbound
 * context on the caller's async chain, replacing any earlier one; production code is always wrapped.
 * Inside runAsCompany the run company is the starting value and a different session company throws.
 */
export function enterRequestCompanyContext(): void {
  const current = storage.getStore();
  if (current?.kind === "request" && current.scoped) return;
  storage.enterWith(freshRequestContext(false));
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
