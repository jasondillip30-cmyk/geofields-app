// Sentinel C-15.2: GET /api/drilling-reports must not list another person's DRAFT
// to Field or Staff. Drafts are visible to the author, plus Office, Admin and Manager.
// Pure helper test (no database).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { withDraftPlodListScope, canReviewDraftPlods } from "../src/lib/drilling-report-draft-scope";

assert.equal(canReviewDraftPlods("ADMIN"), true);
assert.equal(canReviewDraftPlods("MANAGER"), true);
assert.equal(canReviewDraftPlods("OFFICE"), true);
for (const role of ["FIELD", "STAFF", "MECHANIC", null, undefined] as const) {
  assert.equal(canReviewDraftPlods(role), false, `${role} cannot review others' drafts`);
}

const fieldId = "usr-field-a";
const otherId = "usr-field-b";
const base = { projectId: "prj-1" };

const fieldAll = withDraftPlodListScope(base, { userId: fieldId, role: "FIELD" });
assert.deepEqual(fieldAll, {
  projectId: "prj-1",
  OR: [{ approvalStatus: { not: "DRAFT" } }, { submittedById: fieldId }]
});
assert.notEqual((fieldAll as { submittedById?: string }).submittedById, otherId);

const fieldDraftsOnly = withDraftPlodListScope({ ...base, approvalStatus: "DRAFT" }, {
  userId: fieldId,
  role: "FIELD",
  approvalStatus: "DRAFT"
});
assert.equal((fieldDraftsOnly as { submittedById?: string }).submittedById, fieldId);
assert.equal((fieldDraftsOnly as { approvalStatus?: string }).approvalStatus, "DRAFT");

const fieldApproved = withDraftPlodListScope({ ...base, approvalStatus: "APPROVED" }, {
  userId: fieldId,
  role: "FIELD",
  approvalStatus: "APPROVED"
});
assert.deepEqual(fieldApproved, { projectId: "prj-1", approvalStatus: "APPROVED" });

for (const role of ["ADMIN", "MANAGER", "OFFICE"] as const) {
  const scoped = withDraftPlodListScope(base, { userId: "usr-office", role });
  assert.deepEqual(scoped, base, `${role} sees all drafts in scope`);
  const drafts = withDraftPlodListScope({ approvalStatus: "DRAFT" }, { userId: "usr-office", role, approvalStatus: "DRAFT" });
  assert.deepEqual(drafts, { approvalStatus: "DRAFT" }, `${role} is not limited to their own drafts`);
}

const page = readFileSync("src/app/api/drilling-reports/route.ts", "utf8");
assert.match(page, /withDraftPlodListScope\(/, "GET /api/drilling-reports applies the draft list scope");
assert.match(page, /canReviewDraftPlods|withDraftPlodListScope/, "the list route uses the C-15 helper");

console.log("drilling report draft scope checks passed.");
