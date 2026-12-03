import assert from "node:assert/strict";

import { canAccess } from "../src/lib/auth/permissions";
import { labelForRole, pageTitleForRole, projectOperationsLabel } from "../src/lib/project-operations-label";
import { visibleSidebarNavGroups } from "../src/lib/sidebar-nav";
import type { UserRole } from "../src/lib/types";

const roles: UserRole[] = ["ADMIN", "MANAGER", "OFFICE", "FIELD", "MECHANIC", "STAFF"];

for (const role of roles) {
  const expected = canAccess(role, "finance:view") ? "Project Money" : "Drilling Progress";
  assert.equal(projectOperationsLabel(role), expected, role);
  assert.equal(labelForRole("Project Operations", role), expected, `${role} nav label`);
  assert.equal(labelForRole("Projects", role), "Projects", `${role} other labels untouched`);
  assert.equal(pageTitleForRole("Project Operations / Profit", role), `${expected} / Profit`, role);
  assert.equal(pageTitleForRole("Approvals", role), "Approvals", role);
}

for (const role of ["ADMIN", "MANAGER", "OFFICE"] as const) {
  assert.equal(projectOperationsLabel(role), "Project Money", role);
}
assert.equal(projectOperationsLabel("FIELD"), "Drilling Progress");
assert.equal(projectOperationsLabel("MECHANIC"), "Drilling Progress");
assert.equal(projectOperationsLabel(null), "Project Operations");

// The nav entry itself is unchanged: same visibility (finance:view or drilling:view), only the shown text differs.
for (const role of roles) {
  const items = visibleSidebarNavGroups(role, "project").flatMap((group) => group.items);
  const entry = items.find((item) => item.href === "/spending");
  const shouldSee = canAccess(role, "finance:view") || canAccess(role, "drilling:view");
  assert.equal(Boolean(entry), shouldSee, `${role} /spending nav visibility unchanged`);
  if (entry) {
    assert.equal(labelForRole(entry.label, role), projectOperationsLabel(role), role);
  }
}

console.log("GF-9 role label checks passed.");
