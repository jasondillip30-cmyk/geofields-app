import assert from "node:assert/strict";

import { getDefaultRouteForRole } from "../src/lib/auth/landing";
import { postLoginTarget } from "../src/lib/auth/post-login";
import { canAccess } from "../src/lib/auth/permissions";
import { getPermissionForPath } from "../src/lib/auth/route-permissions";

for (const role of ["OFFICE", "MANAGER", "ADMIN"] as const) {
  const href = getDefaultRouteForRole(role);
  assert.equal(href.split("?")[0], "/approvals", `${role} lands on Approvals`);
  assert.match(href, /workspace=workshop/, `${role} Approvals landing carries workshop scope so the page is not hidden`);
  assert.equal(postLoginTarget({ requested: null, serverNext: null, role }), href, `${role} sign-in goes to Approvals`);
  const permission = getPermissionForPath("/approvals");
  assert.ok(permission && canAccess(role, permission), `${role} may open /approvals`);
}

assert.equal(getDefaultRouteForRole("FIELD"), "/projects");
assert.notEqual(getDefaultRouteForRole("MECHANIC").split("?")[0], "/approvals");

console.log("launch office/manager/admin Approvals landing: ok");
