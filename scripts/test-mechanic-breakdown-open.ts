import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { canAccess } from "../src/lib/auth/permissions";
import { canResolveBreakdown } from "../src/lib/auth/breakdown-access";

assert.equal(canAccess("MECHANIC", "breakdowns:view"), true, "Mechanic can open the breakdowns page");
assert.equal(canAccess("MECHANIC", "breakdowns:submit"), true, "Mechanic can open (create) a breakdown record");
assert.equal(canResolveBreakdown("MECHANIC"), false, "Mechanic still cannot close a breakdown");
assert.equal(canResolveBreakdown("FIELD"), true);
assert.equal(canResolveBreakdown("ADMIN"), true);
assert.equal(canResolveBreakdown("OFFICE"), false);
assert.equal(canResolveBreakdown("MANAGER"), false);

const resolveRoute = readFileSync("src/app/api/breakdowns/[breakdownId]/route.ts", "utf8");
assert.match(resolveRoute, /canResolveBreakdown/, "the resolve API uses the close-role check");
const view = readFileSync("src/app/breakdowns/breakdowns-page-view.tsx", "utf8");
assert.match(view, /canResolveBreakdown/, "the resolve control is hidden when the role cannot close");

console.log("mechanic breakdown open: ok");
