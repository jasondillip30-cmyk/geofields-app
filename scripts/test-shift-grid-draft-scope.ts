// Sentinel follow-up: GET /api/drilling-reports/shift-grid must not show
// other people's DRAFT chips to Field or Staff. Apply withDraftPlodListScope.
// Pure source + helper test (no database).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { withDraftPlodListScope } from "../src/lib/drilling-report-draft-scope";

const fieldId = "usr-field-a";
const weekWhere = {
  projectId: "prj-1",
  date: { gte: new Date("2026-12-07T00:00:00.000Z"), lt: new Date("2026-12-14T00:00:00.000Z") }
};

type ScopedWeek = typeof weekWhere & { OR?: unknown };
const fieldScope = withDraftPlodListScope(weekWhere, { userId: fieldId, role: "FIELD" }) as ScopedWeek;
assert.deepEqual(fieldScope.OR, [
  { approvalStatus: { not: "DRAFT" } },
  { submittedById: fieldId }
]);
assert.equal(fieldScope.projectId, "prj-1");

const staffScope = withDraftPlodListScope(weekWhere, { userId: "usr-staff-a", role: "STAFF" }) as ScopedWeek;
assert.deepEqual(staffScope.OR, [
  { approvalStatus: { not: "DRAFT" } },
  { submittedById: "usr-staff-a" }
]);

for (const role of ["ADMIN", "MANAGER", "OFFICE"] as const) {
  const scoped = withDraftPlodListScope(weekWhere, { userId: "usr-reviewer", role });
  assert.deepEqual(scoped, weekWhere, `${role} sees every plod in the week, including drafts`);
  assert.equal("OR" in scoped, false);
}

const route = readFileSync("src/app/api/drilling-reports/shift-grid/route.ts", "utf8");
assert.match(route, /withDraftPlodListScope\s*\(/, "GET shift-grid applies withDraftPlodListScope");
assert.match(
  route,
  /userId:\s*auth\.session\.userId/,
  "shift-grid draft scope uses the signed-in user"
);
assert.match(
  route,
  /role:\s*auth\.session\.role/,
  "shift-grid draft scope uses the signed-in role"
);

console.log("shift-grid draft scope checks passed.");
