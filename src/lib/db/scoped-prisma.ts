// Fail-closed, company-scoped Prisma client (spec multi-company.md sections 2.2 and 2.3).
//
// createScopedPrisma(base) returns base.$extends(...) where EVERY operation needs a company context
// (see ./company-context.ts) and is forced into that company:
//   - reads, counts, aggregate, groupBy, updateMany, deleteMany: `companyId` is added to `where`;
//   - findUnique / update / delete / upsert: `companyId` is added to the unique `where` (Prisma
//     extended unique filters), so another company's id finds nothing; a per-company business unique
//     given alone ({ email }, { sku }, AppSetting { key }) is lifted to its compound form (companyId_email);
//   - create / createMany / createManyAndReturn / upsert.create: `companyId` is stamped on every row,
//     including nested creates, connectOrCreate and nested createMany, walked through the Prisma DMMF;
//   - nested connect / set / disconnect / delete / update / updateMany / deleteMany / upsert get the
//     company filter on their `where`;
//   - a `companyId` (or `company` relation write) for another company in data or where throws; a
//     row can never be moved to another company through this client;
//   - `$queryRawUnsafe` / `$executeRawUnsafe` always throw; `$queryRaw` / `$executeRaw` throw unless the
//     SQL references "companyId" and binds the current company id (heuristic; RLS in phase 6 is the real
//     control for raw SQL);
//   - unknown operations throw, so a new Prisma operation cannot bypass the scope.
// Global models: `Role` is read-only here; `Company` is read-only and limited to the current company.
// Neither may traverse a relation (include, select, _count, relation filter or orderBy), at the top
// level or when reached from a tenant model, because a global row links to every company's rows.
// There is no bypass on this client. Unscoped access (login, signup, platform, seeds, migrations) uses
// the plain PrismaClient, which phase 2 exports as `unscopedPrisma` behind an ESLint allowlist.
//
// Phase 2: src/lib/prisma.ts exports this client; the API guard and page session enter the context.
import { Prisma, type PrismaClient } from "@prisma/client";

import { TenantScopeError, requireCompanyId } from "./company-context";
import type { ScopedPrismaClient } from "./scoped-types";

type Dict = Record<string, unknown>;
type RelationInfo = { model: string; isList: boolean };

const COMPANY_MODEL = "Company";
const READ_ONLY_GLOBAL_MODELS = new Set(["Role", COMPANY_MODEL]);
// Account tables (spec 1, 10 item 4): never reachable from the scoped client, except a membership's (or an
// invite's) `account` read as `select: { id, email }`, or filtered on those two columns. Only
// src/lib/auth/accounts/* touches them (unscoped client, arch:guard 'accounts').
const ACCOUNT_MODELS = new Set(["Account", "AccountIdentity", "AccountRecoveryCode", "AccountToken", "LoginSession", "AccountEvent"]);
const ACCOUNT_VISIBLE_FIELDS = new Set(["id", "email"]);

function checkAccountRelation(rel: { model: string }, key: string, value: unknown, path: string, kind: "select" | "where" | "orderBy") {
  if (!ACCOUNT_MODELS.has(rel.model)) return false;
  const deny2 = (): never => deny(`${path}.${key}: ${rel.model} is account data; only account { select: { id, email } } is readable here`);
  if (rel.model !== "Account") deny2();
  if (kind === "select") {
    if (!isObject(value) || Object.keys(value).some((k) => k !== "select") || !isObject((value as Dict).select)) deny2();
    for (const [field, on] of Object.entries((value as Dict).select as Dict)) if (on !== false && on !== undefined && !ACCOUNT_VISIBLE_FIELDS.has(field)) deny2();
    return true;
  }
  if (value === null || value === undefined) return true;
  if (!isObject(value)) deny2();
  const inner = kind === "where" && Object.keys(value).some((k) => RELATION_FILTER_OPS.has(k))
    ? Object.entries(value).flatMap(([op, v]) => (RELATION_FILTER_OPS.has(op) && isObject(v) ? Object.keys(v) : [op]))
    : Object.keys(value);
  if (inner.some((field) => !ACCOUNT_VISIBLE_FIELDS.has(field))) deny2();
  return true;
}

const READ_OPERATIONS = new Set(["findMany", "findFirst", "findFirstOrThrow", "count", "aggregate", "groupBy"]);
const UNIQUE_READ_OPERATIONS = new Set(["findUnique", "findUniqueOrThrow"]);
const ALL_OPERATIONS = new Set([
  ...READ_OPERATIONS, ...UNIQUE_READ_OPERATIONS,
  "create", "createMany", "createManyAndReturn", "update", "updateMany", "updateManyAndReturn", "upsert", "delete", "deleteMany"
]);

const models = Prisma.dmmf.datamodel.models;
/** Models that carry a companyId column: the tenant models (derived, so new models are covered). */
export const TENANT_MODELS: ReadonlySet<string> = new Set(
  models.filter((m) => m.fields.some((f) => f.name === "companyId" && f.kind === "scalar")).map((m) => m.name)
);
const relations = new Map<string, Map<string, RelationInfo>>(
  models.map((m) => [m.name, new Map(m.fields.filter((f) => f.kind === "object").map((f) => [f.name, { model: f.type, isList: f.isList }]))])
);
/** Owning-side relation fields (the model holds the FK); their presence means the "checked" create input. */
const owningRelations = new Map<string, Set<string>>(
  models.map((m) => [m.name, new Set(m.fields.filter((f) => f.kind === "object" && (f.relationFromFields?.length ?? 0) > 0).map((f) => f.name))])
);

/** Per model: field f -> compound unique name for ([companyId, f]) (from @@unique or @@id), e.g. email -> companyId_email. */
const companyCompoundUniques = new Map<string, Map<string, string>>(
  models.map((m) => {
    const keys = [...m.uniqueFields, ...(m.primaryKey ? [m.primaryKey.fields] : [])];
    const byField = new Map<string, string>();
    for (const fields of keys) {
      if (fields.length === 2 && fields[0] === "companyId") byField.set(fields[1], `companyId_${fields[1]}`);
    }
    return [m.name, byField];
  })
);
const UNIQUE_WHERE_OPERATIONS = new Set(["findUnique", "findUniqueOrThrow", "update", "delete", "upsert"]);

const isObject = (value: unknown): value is Dict => typeof value === "object" && value !== null && !Array.isArray(value);
const asArray = <T>(value: T | T[]): T[] => (Array.isArray(value) ? value : [value]);
const lowerFirst = (name: string) => name.charAt(0).toLowerCase() + name.slice(1);

function deny(message: string): never {
  throw new TenantScopeError(message);
}

/** Add `companyId` to a where (unique or not). Another company's id, or a non-literal filter, throws. */
function scopeWhere(model: string, where: unknown, companyId: string): Dict {
  if (where !== undefined && !isObject(where)) deny(`${model}: invalid where`);
  if (where) checkWhereShape(model, where, model);
  const scoped: Dict = { ...(where ?? {}) };
  if (scoped.companyId !== undefined && scoped.companyId !== companyId) {
    deny(`${model}: where.companyId must be the current company (plain value only)`);
  }
  for (const [key, value] of Object.entries(scoped)) {
    // Compound unique inputs that include companyId, e.g. companyId_id / companyId_key.
    if (key.startsWith("companyId_") && (!isObject(value) || value.companyId !== companyId)) {
      deny(`${model}: ${key}.companyId must be the current company`);
    }
  }
  if (scoped.company !== undefined) deny(`${model}: filtering on the company relation is not allowed; it is implied`);
  scoped.companyId = companyId;
  return scoped;
}

/**
 * Business uniques are per company ((companyId, email), (companyId, sku), AppSetting (companyId, key), ...).
 * A unique where that names only such a field ({ email }) is lifted to its compound form
 * ({ companyId_email: { companyId, email } }) so callers of the scoped client can keep writing { email }.
 */
function liftCompanyUnique(model: string, where: unknown, companyId: string): unknown {
  if (!isObject(where) || where.id !== undefined) return where;
  if (Object.keys(where).some((key) => key.startsWith("companyId_"))) return where;
  const compounds = companyCompoundUniques.get(model);
  if (!compounds) return where;
  const hits = Object.keys(where).filter((key) => compounds.has(key));
  if (hits.length !== 1) return where;
  const field = hits[0];
  const value = where[field];
  if (typeof value !== "string" && typeof value !== "number") return where;
  const rest: Dict = { ...where };
  delete rest[field];
  return { ...rest, [compounds.get(field)!]: { companyId, [field]: value } };
}

function checkCompanyValue(model: string, data: Dict, companyId: string) {
  if (data.companyId !== undefined && data.companyId !== companyId) deny(`${model}: data.companyId must be the current company`);
  if (data.company !== undefined) deny(`${model}: writing the company relation is not allowed; it is set from the context`);
  // Linking a membership or an invite to an account is account work (src/lib/auth/accounts/*), never a tenant write.
  for (const key of ["accountId", "acceptedAccountId"]) {
    if (data[key] !== undefined) deny(`${model}: ${key} is set by the accounts code, not through the scoped client`);
  }
}

/** Stamp companyId on one row of create data (top level or nested) and walk its nested writes. */
function stampCreate(model: string, data: unknown, companyId: string): Dict {
  if (!isObject(data)) deny(`${model}: invalid create data`);
  checkCompanyValue(model, data, companyId);
  const out = walkRelations(model, data, companyId);
  const owning = owningRelations.get(model) ?? new Set();
  const checked = Object.keys(out).some((key) => owning.has(key) && key !== "company");
  delete out.companyId;
  // Prisma's "checked" input (relation objects) cannot take the scalar, the "unchecked" one needs it.
  if (checked) out.company = { connect: { id: companyId } };
  else out.companyId = companyId;
  return out;
}

/** Update data: companyId may not change; nested writes are scoped. */
function scopeUpdateData(model: string, data: unknown, companyId: string): Dict {
  if (!isObject(data)) deny(`${model}: invalid update data`);
  checkCompanyValue(model, data, companyId);
  const out = walkRelations(model, data, companyId);
  delete out.companyId;
  return out;
}

function walkRelations(model: string, data: Dict, companyId: string): Dict {
  const out: Dict = { ...data };
  const rels = relations.get(model);
  for (const [field, value] of Object.entries(data)) {
    const rel = rels?.get(field);
    if (!rel || field === "company" || value === undefined) continue;
    if (!isObject(value)) deny(`${model}.${field}: invalid nested write`);
    out[field] = scopeNestedWrite(`${model}.${field}`, rel, value, companyId);
  }
  return out;
}

function scopeNestedWrite(path: string, rel: RelationInfo, ops: Dict, companyId: string): Dict {
  const target = rel.model;
  if (!TENANT_MODELS.has(target)) {
    // Global targets: only linking to a Role is allowed.
    if (target === "Role" && Object.keys(ops).every((op) => op === "connect" || op === "disconnect")) {
      for (const value of Object.values(ops)) if (isObject(value)) checkWhereShape("Role", value, path);
      return ops;
    }
    deny(`${path}: nested writes to ${target} are not allowed on the scoped client`);
  }
  const where = (value: unknown) => scopeWhere(target, value, companyId);
  const out: Dict = {};
  for (const [op, value] of Object.entries(ops)) {
    switch (op) {
      case "create":
        out.create = Array.isArray(value) ? value.map((row) => stampCreate(target, row, companyId)) : stampCreate(target, value, companyId);
        break;
      case "createMany": {
        if (!isObject(value)) deny(`${path}: invalid createMany`);
        out.createMany = { ...value, data: asArray(value.data).map((row) => {
          if (!isObject(row)) deny(`${path}: invalid createMany row`);
          checkCompanyValue(target, row, companyId);
          return { ...row, companyId };
        }) };
        break;
      }
      case "connectOrCreate":
        out.connectOrCreate = asArray(value).map((entry) => {
          if (!isObject(entry)) deny(`${path}: invalid connectOrCreate`);
          return { where: where(entry.where), create: stampCreate(target, entry.create, companyId) };
        });
        if (!Array.isArray(value)) out.connectOrCreate = (out.connectOrCreate as Dict[])[0];
        break;
      case "connect":
      case "set":
        out[op] = Array.isArray(value) ? value.map(where) : where(value);
        break;
      case "disconnect":
      case "delete":
        // `true` on a to-one relation acts on the already-scoped parent's own child.
        out[op] = typeof value === "boolean" ? value : Array.isArray(value) ? value.map(where) : where(value);
        break;
      case "deleteMany":
        out.deleteMany = Array.isArray(value) ? value.map(where) : where(value);
        break;
      case "update":
      case "updateMany":
        out[op] = asArray(value).map((entry) => {
          if (!isObject(entry)) deny(`${path}: invalid ${op}`);
          const wrapped = "data" in entry && Object.keys(entry).every((key) => key === "data" || key === "where");
          if (!wrapped) {
            if (rel.isList || op === "updateMany") deny(`${path}: ${op} needs { where, data }`);
            return scopeUpdateData(target, entry, companyId); // to-one shorthand: update: { ...data }
          }
          return { where: where(entry.where), data: scopeUpdateData(target, entry.data, companyId) };
        });
        if (!Array.isArray(value)) out[op] = (out[op] as Dict[])[0];
        break;
      case "upsert":
        out.upsert = asArray(value).map((entry) => {
          if (!isObject(entry)) deny(`${path}: invalid upsert`);
          return {
            ...(entry.where !== undefined || rel.isList ? { where: where(entry.where) } : {}),
            create: stampCreate(target, entry.create, companyId),
            update: scopeUpdateData(target, entry.update, companyId)
          };
        });
        if (!Array.isArray(value)) out.upsert = (out.upsert as Dict[])[0];
        break;
      default:
        deny(`${path}: unsupported nested operation "${op}"`);
    }
  }
  return out;
}

// --- Relation traversal through global models (Sentinel F1) ---------------------------------------
// Tenant -> tenant traversal is safe: the composite FKs keep every related row in the same company.
// A global model (Role, Company) has no companyId, so ANY relation reached through it could list
// rows of every company (e.g. role.findMany({ include: { users: true } }) returns every company's
// users with passwordHash). So: on a global model, no relation may be included, selected, counted,
// filtered on or ordered by, at the top level or when reached through a tenant model's relation.
const RELATION_FILTER_OPS = new Set(["some", "every", "none", "is", "isNot"]);

function relationOf(model: string, field: string) {
  return relations.get(model)?.get(field);
}

function denyGlobalTraversal(model: string, field: string, path: string): never {
  deny(`${path}: ${model} is global; reading its relation "${field}" could reach other companies' rows`);
}

function checkWhereShape(model: string, where: unknown, path: string): void {
  if (where === undefined || where === null) return;
  if (Array.isArray(where)) { for (const w of where) checkWhereShape(model, w, path); return; }
  if (!isObject(where)) return;
  for (const [key, value] of Object.entries(where)) {
    if (value === undefined) continue;
    if (key === "AND" || key === "OR" || key === "NOT") { checkWhereShape(model, value, path); continue; }
    const rel = relationOf(model, key);
    if (!rel) continue;
    if (READ_ONLY_GLOBAL_MODELS.has(model)) denyGlobalTraversal(model, key, path);
    if (checkAccountRelation(rel, key, value, path, "where")) continue;
    if (!isObject(value)) continue; // null / undefined checks on a to-one relation
    const ops = Object.keys(value).filter((k) => RELATION_FILTER_OPS.has(k));
    if (ops.length) for (const op of ops) checkWhereShape(rel.model, value[op], `${path}.${key}.${op}`);
    else checkWhereShape(rel.model, value, `${path}.${key}`); // to-one shorthand
  }
}

function checkOrderByShape(model: string, orderBy: unknown, path: string): void {
  if (Array.isArray(orderBy)) { for (const o of orderBy) checkOrderByShape(model, o, path); return; }
  if (!isObject(orderBy)) return;
  for (const [key, value] of Object.entries(orderBy)) {
    const rel = relationOf(model, key);
    if (!rel) continue;
    if (READ_ONLY_GLOBAL_MODELS.has(model)) denyGlobalTraversal(model, key, path);
    if (checkAccountRelation(rel, key, value, path, "orderBy")) continue;
    if (isObject(value)) checkOrderByShape(rel.model, value, `${path}.${key}`);
  }
}

function checkSelectionShape(model: string, selection: unknown, path: string): void {
  if (!isObject(selection)) return;
  for (const [key, value] of Object.entries(selection)) {
    if (value === undefined || value === false) continue;
    if (key === "_count") {
      if (READ_ONLY_GLOBAL_MODELS.has(model)) denyGlobalTraversal(model, key, path);
      const counted = isObject(value) && isObject(value.select) ? value.select : {};
      for (const [field, spec] of Object.entries(counted)) {
        const rel = relationOf(model, field);
        if (rel && ACCOUNT_MODELS.has(rel.model)) deny(`${path}._count.${field}: ${rel.model} is account data`);
        if (rel && isObject(spec)) checkWhereShape(rel.model, spec.where, `${path}._count.${field}`);
      }
      continue;
    }
    const rel = relationOf(model, key);
    if (!rel) continue;
    if (READ_ONLY_GLOBAL_MODELS.has(model)) denyGlobalTraversal(model, key, path);
    if (checkAccountRelation(rel, key, value, path, "select")) continue;
    if (isObject(value)) checkReadShape(rel.model, value, `${path}.${key}`);
  }
}

/** Walk include / select / where / orderBy of an operation (or of a nested relation read). */
function checkReadShape(model: string, args: Dict, path: string): void {
  checkSelectionShape(model, args.include, path);
  checkSelectionShape(model, args.select, path);
  checkWhereShape(model, args.where, path);
  checkOrderByShape(model, args.orderBy, path);
}

function scopeModelArgs(model: string, operation: string, args: Dict | undefined, companyId: string): Dict {
  const a: Dict = { ...(args ?? {}) };
  if (!ALL_OPERATIONS.has(operation)) deny(`${model}.${operation}: unknown operation`);
  checkReadShape(model, a, `${model}.${operation}`);
  if (READ_ONLY_GLOBAL_MODELS.has(model)) {
    if (!READ_OPERATIONS.has(operation) && !UNIQUE_READ_OPERATIONS.has(operation)) {
      deny(`${model}.${operation}: ${model} is read-only on the scoped client`);
    }
    if (model === COMPANY_MODEL) {
      const where: Dict = isObject(a.where) ? { ...a.where } : {};
      if (where.id !== undefined && where.id !== companyId) deny("Company: only the current company is visible");
      where.id = companyId;
      a.where = where;
    }
    return a;
  }
  if (!TENANT_MODELS.has(model)) deny(`${model}: not a tenant model and not on the global allowlist`);
  if (UNIQUE_WHERE_OPERATIONS.has(operation)) a.where = liftCompanyUnique(model, a.where, companyId);
  switch (operation) {
    case "create":
      a.data = stampCreate(model, a.data, companyId);
      break;
    case "createMany":
    case "createManyAndReturn":
      a.data = asArray(a.data as Dict | Dict[]).map((row) => {
        if (!isObject(row)) deny(`${model}.${operation}: invalid row`);
        checkCompanyValue(model, row, companyId);
        return { ...row, companyId };
      });
      break;
    case "update":
    case "updateMany":
    case "updateManyAndReturn":
      a.where = scopeWhere(model, a.where, companyId);
      a.data = scopeUpdateData(model, a.data, companyId);
      break;
    case "upsert":
      a.where = scopeWhere(model, a.where, companyId);
      a.create = stampCreate(model, a.create, companyId);
      a.update = scopeUpdateData(model, a.update, companyId);
      break;
    default:
      // reads, unique reads, count, aggregate, groupBy, delete, deleteMany
      a.where = scopeWhere(model, a.where, companyId);
  }
  return a;
}

function rawSqlParts(args: unknown): { text: string; values: unknown[] } {
  // Prisma passes the tagged-template Sql object (strings + values) or [strings, ...values].
  if (isObject(args) && Array.isArray(args.strings)) return { text: (args.strings as string[]).join("?"), values: (args.values as unknown[]) ?? [] };
  if (isObject(args) && typeof args.sql === "string") return { text: args.sql, values: (args.values as unknown[]) ?? [] };
  if (Array.isArray(args) && isObject(args[0]) && Array.isArray((args[0] as Dict).strings)) return rawSqlParts(args[0]);
  if (Array.isArray(args) && Array.isArray(args[0])) return { text: (args[0] as string[]).join("?"), values: args.slice(1) };
  deny("raw query: unrecognised arguments");
}

function checkRawQuery(operation: string, args: unknown, companyId: string) {
  if (operation === "$queryRaw" || operation === "$executeRaw") {
    const { text, values } = rawSqlParts(args);
    if (!text.includes('"companyId"') || !values.includes(companyId)) {
      deny(`${operation}: raw SQL on the scoped client must filter by "companyId" = <current company> (spec 2.3)`);
    }
    return;
  }
  deny(`${operation}: not allowed on the scoped client`);
}

function extendScoped(base: PrismaClient) {
  return base.$extends({
    name: "geofields-company-scope",
    query: {
      async $allOperations({ model, operation, args, query }) {
        const companyId = requireCompanyId(model ? `${model}.${operation}` : operation);
        if (!model) {
          checkRawQuery(operation, args, companyId);
          return query(args);
        }
        return query(scopeModelArgs(model, operation, args as Dict | undefined, companyId) as typeof args);
      }
    }
  });
}

// Sentinel F5: Prisma's interactive-transaction client exposes `$parent`, which is the UNEXTENDED
// client (a full bypass). Hide it on the scoped client and on every `tx` handed to a callback.
// `$extends` is hidden too: a further-extended client would not carry this wrapper.
const HIDDEN_PROPS = new Set<PropertyKey>(["$parent", "$extends"]);

function hideParent<T extends object>(client: T, wrapTransaction: boolean): T {
  return new Proxy(client, {
    get(target, prop) {
      if (HIDDEN_PROPS.has(prop)) deny(`${String(prop)} is not available on the scoped client`);
      const value = Reflect.get(target, prop, target);
      if (wrapTransaction && prop === "$transaction" && typeof value === "function") {
        return (arg: unknown, options?: unknown) =>
          typeof arg === "function"
            ? value.call(target, (tx: object) => (arg as (tx: object) => unknown)(hideParent(tx, false)), options)
            : value.call(target, arg, options);
      }
      return typeof value === "function" ? value.bind(target) : value;
    }
  });
}

/**
 * The scoped client. Its static type (./scoped-types.ts) is the PrismaClient shape with `companyId` /
 * `company` removed from tenant-model write inputs, because this client stamps them; `$parent` /
 * `$extends` throw at runtime and are not in the type.
 */
export function createScopedPrisma(base: PrismaClient): ScopedPrismaClient {
  return hideParent(extendScoped(base), true) as unknown as ScopedPrismaClient;
}

export type { ScopedDb, ScopedInput, ScopedPrismaClient, ScopedTransactionClient } from "./scoped-types";

/** Delegate name on the client for a model (e.g. "InventoryItem" -> "inventoryItem"); used by tests. */
export const delegateName = lowerFirst;
