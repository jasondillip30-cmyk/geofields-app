// Q3-1: user-facing copy uses Metres / metre, not Meters / meter, on /spending and leftover pages.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const spendingFiles = [
  "src/app/spending/spending-drilling-workspace.tsx",
  "src/app/spending/drilling-reports/page.tsx",
  "src/app/spending/page.tsx",
  "src/app/api/spending/summary/route.ts"
];
for (const file of spendingFiles) {
  const src = readFileSync(file, "utf8");
  assert.doesNotMatch(src, /\bMeters\b/, `${file} has no leftover "Meters"`);
  assert.doesNotMatch(src, /\b[Pp]er meter\b/, `${file} has no leftover "per meter"`);
  assert.doesNotMatch(src, /cost per meter/i, `${file} has no leftover "cost per meter"`);
}
const spendingWorkspace = readFileSync("src/app/spending/spending-drilling-workspace.tsx", "utf8");
assert.match(spendingWorkspace, /Metres drilled/, "the spending workspace heading is Metres drilled");
assert.match(spendingWorkspace, /title=\{`Metres:/, "chart tooltips say Metres");
assert.match(spendingWorkspace, /Total cost per metre/, "the cost card title uses metre");

const spendingDetail = readFileSync("src/app/spending/drilling-reports/page.tsx", "utf8");
assert.match(spendingDetail, /label="Metres drilled today"/, "the report detail says Metres drilled today");
assert.match(spendingDetail, /label="Consumables cost per metre"/, "consumables cost uses metre");

console.log("Q3-1 metres spelling passed: /spending and leftovers use Metres / metre");
