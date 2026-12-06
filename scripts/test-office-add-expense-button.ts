import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { canAccess } from "../src/lib/auth/permissions";

assert.equal(canAccess("OFFICE", "expenses:manual"), true, "Office already has the capture permission; do not widen it");
assert.equal(canAccess("FIELD", "expenses:manual"), false);
assert.equal(canAccess("MECHANIC", "expenses:manual"), false);

const spending = readFileSync("src/app/spending/page.tsx", "utf8");
assert.match(spending, /expenses:manual/, "the Add expense control is gated on the existing capture permission");
assert.match(spending, />Add expense</, "the spending page has an Add expense button");

console.log("office Add expense button: ok");
