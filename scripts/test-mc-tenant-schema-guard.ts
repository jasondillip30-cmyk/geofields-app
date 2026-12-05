// Multi-company phase 1: every tenant model has companyId (and the guard catches new models that do not).
// Pure schema test, no database.
import assert from "node:assert/strict";
import { GLOBAL_MODELS, checkRepoTenantSchema, checkTenantSchema } from "./lib/tenant-schema-guard";

const REQUIRE_NOT_NULL = true;

const repo = checkRepoTenantSchema(process.cwd(), { requireNotNull: REQUIRE_NOT_NULL });
assert.deepEqual(repo.failures, [], "schema.prisma tenant guard:\n" + repo.failures.join("\n"));
assert.equal(repo.tenantModels.length, 48, "expected 48 tenant models (41 from the spec + AppSetting + UserInvite + JoinLink + DrillingSummary + CostVisibilitySetting + SafetyHoursWorked + InvoiceRequest)");
assert.ok(!repo.tenantModels.includes("Role"));
assert.ok(!repo.tenantModels.includes("Company"));

// A new model without companyId is caught.
const scoped = `model Thing {\n  id String @id\n  companyId String\n  company Company @relation(fields: [companyId], references: [id])\n\n  @@unique([companyId, id])\n}\n`;
assert.deepEqual(checkTenantSchema(scoped).failures, []);
const unscoped = `model NewThing {\n  id String @id\n  name String\n}\n`;
assert.match(checkTenantSchema(unscoped).failures.join("\n"), /NewThing: tenant model has no companyId/);
// Missing relation and missing leading index are caught.
const noRelation = `model A {\n  id String @id\n  companyId String\n\n  @@index([companyId])\n}\n`;
assert.match(checkTenantSchema(noRelation).failures.join("\n"), /A: missing relation/);
const noIndex = `model B {\n  id String @id\n  companyId String\n  company Company @relation(fields: [companyId], references: [id])\n  @@index([id, companyId])\n}\n`;
assert.match(checkTenantSchema(noIndex).failures.join("\n"), /B: needs an @@unique or @@index/);
// Nullable companyId is caught once NOT NULL is required.
const nullable = scoped.replace("companyId String", "companyId String?").replace("Company @relation", "Company? @relation");
assert.match(checkTenantSchema(nullable, { requireNotNull: true }).failures.join("\n"), /must be required/);
// Phase 2: a companyId default (the old transitional one, or any other) is caught.
const withDefault = scoped.replace("companyId String", 'companyId String @default("cmp_geofields")');
assert.match(checkTenantSchema(withDefault).failures.join("\n"), /must not have a @default/);
// Global models are skipped.
for (const name of GLOBAL_MODELS) assert.deepEqual(checkTenantSchema(`model ${name} {\n  id String @id\n}\n`).failures, []);

console.log(`tenant schema guard passed: ${repo.tenantModels.length} tenant models, ${GLOBAL_MODELS.length} global names allowlisted`);
