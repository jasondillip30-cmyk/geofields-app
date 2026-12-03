// Multi-company schema guard (spec multi-company.md section 6.7).
// Every Prisma model is tenant-owned unless it is listed in GLOBAL_MODELS. A tenant model must have:
//   - a `companyId String` column (required once the backfill migration has run),
//   - a `company Company @relation(fields: [companyId], ...)` relation,
//   - at least one @@unique / @@index whose first column is companyId.
// New models fail this guard until they are either scoped or explicitly added to GLOBAL_MODELS.
import fs from "node:fs";
import path from "node:path";

export const GLOBAL_MODELS = [
  "Role",
  "Company",
  "RetiredCompanyCode",
  "PlatformAdmin",
  "PlatformAuditLog",
  "PlatformAccessGrant",
  "LoginThrottle",
  "AuthThrottle",
  // Accounts (spec section 1, 3.1/3.2): one per person across companies; only src/lib/auth/accounts/* touches them.
  "Account",
  "AccountIdentity",
  "AccountRecoveryCode",
  "AccountToken",
  "LoginSession",
  "AccountEvent"
] as const;

export type SchemaModel = { name: string; body: string };

export function parseModels(schema: string): SchemaModel[] {
  const models: SchemaModel[] = [];
  const re = /^model\s+(\w+)\s*\{\n([\s\S]*?)^\}/gm;
  let match: RegExpExecArray | null;
  while ((match = re.exec(schema))) models.push({ name: match[1], body: match[2] });
  return models;
}

export function checkTenantSchema(schema: string, options: { requireNotNull?: boolean } = {}) {
  const requireNotNull = options.requireNotNull ?? true;
  const globals = new Set<string>(GLOBAL_MODELS);
  const failures: string[] = [];
  const tenantModels: string[] = [];
  for (const model of parseModels(schema)) {
    if (globals.has(model.name)) continue;
    tenantModels.push(model.name);
    const field = model.body.match(/^\s+companyId\s+String(\??)(?=\s|$)/m);
    if (!field) {
      failures.push(`${model.name}: tenant model has no companyId column (add it, or list the model in GLOBAL_MODELS with a reason)`);
      continue;
    }
    if (requireNotNull && field[1] === "?") failures.push(`${model.name}: companyId must be required (String, not String?)`);
    // Phase 2: no column default. Writes get companyId from the scoped client or name it explicitly.
    if (/^\s+companyId\s+String\??[^\n]*@default\(/m.test(model.body)) {
      failures.push(`${model.name}: companyId must not have a @default (the scoped client stamps it; unscoped writes name it)`);
    }
    if (!/^\s+company\s+Company\??\s+@relation\(fields:\s*\[companyId\]/m.test(model.body)) {
      failures.push(`${model.name}: missing relation company Company @relation(fields: [companyId], ...)`);
    }
    if (!/^\s+@@(unique|index|id)\(\[\s*companyId\b/m.test(model.body)) {
      failures.push(`${model.name}: needs an @@unique or @@index with companyId as the first column`);
    }
  }
  return { failures, tenantModels };
}

export function checkRepoTenantSchema(root = process.cwd(), options: { requireNotNull?: boolean } = {}) {
  return checkTenantSchema(fs.readFileSync(path.join(root, "prisma/schema.prisma"), "utf8"), options);
}
