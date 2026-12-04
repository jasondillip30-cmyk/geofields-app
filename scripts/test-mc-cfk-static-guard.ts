// Sentinel F7: static (no DB) guard that all SQL-only composite tenant FKs stay in the migrations.
// Runs in the normal suite, and the same check runs in arch:guard (quality:static).
import assert from "node:assert/strict";
import { CFK_MIGRATION, checkCfk, checkRepoCfk, parseCfkMigration } from "./lib/cfk-guard";
import { CONTRACT_CFK_WHERE, EXPECTED_CFK_COUNT, POST_CONTRACT_CFK_TABLES } from "./lib/contract-migrations";

// Sentinel SF1: G1 excludes post-contract tables by owning table + schema, not by a constraint-name LIKE.
assert.equal(EXPECTED_CFK_COUNT, 106);
assert.deepEqual([...POST_CONTRACT_CFK_TABLES], ["DrillingSummary", "SafetyHoursWorked"]);
assert.match(CONTRACT_CFK_WHERE, /conrelid|pg_class/, "the filter names the owning table");
assert.match(CONTRACT_CFK_WHERE, /current_schema/, "the filter is schema-qualified");
assert.doesNotMatch(CONTRACT_CFK_WHERE, /conname NOT LIKE/, "do not exclude by constraint name");


const repo = checkRepoCfk();
assert.deepEqual(repo.failures, [], repo.failures.join("\n"));
assert.equal(repo.count, 109, "109 tenant -> tenant relations (102 + invite/join-link creator and the membership invite/join-link links + DrillingSummary project and rig + SafetyHoursWorked project), each with a cfk_ FK");

const schema = `model Project {
  id String @id
  companyId String
  clientId String
  client Client @relation(fields: [clientId], references: [id])
}
model Client {
  id String @id
  companyId String
  projects Project[]
}
model Note {
  id String @id
  companyId String
  authorId String? @map("writerId")
  author Client? @relation("noteAuthor", fields: [authorId], references: [id])
}
model Role {
  id String @id
}
`;
const b2 = { name: CFK_MIGRATION, sql: "VALUES\n  ('Project', 'clientId', 'Client'),\n  ('Note', 'writerId', 'Client')\n" };
assert.equal(parseCfkMigration(b2.sql).length, 2);
assert.deepEqual(checkCfk(schema, [b2]), [], "matching schema and migration");

// A new relation without a cfk_ row is caught.
const schema2 = schema.replace("model Role {", "model Rig {\n  id String @id\n  companyId String\n  clientId String\n  client Client @relation(fields: [clientId], references: [id])\n}\nmodel Role {");
assert.match(checkCfk(schema2, [b2]).join("\n"), /Rig\.clientId -> Client has no composite cfk_ FK/);
// ...and is fixed by a later migration in the same VALUES form.
assert.deepEqual(checkCfk(schema2, [b2, { name: "20270101000000_add_rig_cfk", sql: "-- cfk_\n  ('Rig', 'clientId', 'Client')" }]), []);
// A stale cfk_ row is caught.
assert.match(checkCfk(schema.replace(/  client Client @relation.*\n/, ""), [b2]).join("\n"), /cfk_ FK Project\.clientId -> Client has no matching relation/);
// A later migration dropping a cfk_ (what prisma migrate dev generates) is caught.
const drop = { name: "20270101000000_prisma_generated", sql: 'ALTER TABLE "Project" DROP CONSTRAINT "cfk_Project_clientId";' };
assert.match(checkCfk(schema, [b2, drop]).join("\n"), /drops a cfk_\* composite FK/);
// Re-adding the transitional default is caught.
const def = { name: "20270101000001_x", sql: `ALTER TABLE "Project" ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';` };
assert.match(checkCfk(schema, [b2, def]).join("\n"), /adds DEFAULT 'cmp_geofields'/);
// Enum labels in a later migration are not cfk rows when the migration has a real cfk VALUES block.
const enumAndBlock = "CREATE TYPE \"S\" AS ENUM ('PENDING', 'ACTIVE', 'REMOVED');\n-- cfk_\nFOR r IN SELECT * FROM (VALUES\n  ('Rig', 'clientId', 'Client')\n  ) AS v(child, col, parent) LOOP";
assert.deepEqual(parseCfkMigration(enumAndBlock), [{ child: "Rig", col: "clientId", parent: "Client" }]);
assert.deepEqual(checkCfk(schema2, [b2, { name: "20270101000000_add_rig_cfk", sql: enumAndBlock }]), []);
// Missing B2 is caught.
assert.match(checkCfk(schema, []).join(), /missing migration/);

console.log(`cfk static guard passed: ${repo.count} composite FKs match schema.prisma; drops, gaps, stale rows and default re-adds are caught`);
