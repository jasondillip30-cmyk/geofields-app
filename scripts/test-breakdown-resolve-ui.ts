import assert from "node:assert/strict";

import {
  breakdownResolveFailureMessage,
  canShowBreakdownResolveAction
} from "../src/app/breakdowns/breakdown-resolve-ui";

for (const role of ["MANAGER", "OFFICE", "MECHANIC"] as const) {
  assert.equal(canShowBreakdownResolveAction(role), false, role);
}

for (const role of ["ADMIN", "FIELD", "STAFF"] as const) {
  assert.equal(canShowBreakdownResolveAction(role), true, role);
}

assert.equal(breakdownResolveFailureMessage(409), "Close the linked maintenance job first");
assert.equal(
  breakdownResolveFailureMessage(
    409,
    "This breakdown still has open linked maintenance records. Complete linked maintenance first or unlink it before resolving the breakdown."
  ),
  "Close the linked maintenance job first"
);
assert.equal(breakdownResolveFailureMessage(403, "Forbidden"), "Forbidden");
assert.equal(breakdownResolveFailureMessage(500), "Failed to resolve breakdown.");

console.log("Breakdown resolve UI permission and error message checks passed.");
