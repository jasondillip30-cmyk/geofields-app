// Sentinel (Re-test ce5afa3): nine inventory / invoice money names were missing from COST_KEYS, so a later omitCostFields / redactCostFields / shapeMoneyForRole
// call could not hide them. No database.
//  - each is a cost key (any case, snake_case too): omitted for a viewer who can never see money, "hidden" when the toggle is off;
//  - nothing changes for a viewer who may see money (value returned as it is);
//  - lookalike non-money names are untouched;
//  - Jason's rule: Staff and Mechanic keep inventory costs. Those come from the inventory routes, which never run these shapers - pinned here by source,
//    and by test-mc-redesign-scout-money (Staff usage-request reply keeps item.unitCost 25.5).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { isCostKey, omitCostFields, redactCostFields } from "../src/lib/cost-visibility";
import { shapeMoneyForRole } from "../src/lib/cost-visibility-pages";

const NEW_KEYS = ["inventoryValue", "totalValue", "availableApprovedValue", "usedValue", "recognizedInventoryCost", "totalPurchaseCost", "latestPurchaseUnitCost", "totalPaid", "outstandingAmount"];
const failures: string[] = [];
const check = (label: string, fn: () => void) => {
  try { fn(); } catch (error) { failures.push(`${label}: ${(error as Error).message.split("\n")[0]}`); }
};
const sample = () => ({
  name: "Core tray", quantityInStock: 4, nested: { rows: [{ sku: "S1", ...Object.fromEntries(NEW_KEYS.map((k) => [k, 12.5])) }] },
  ...Object.fromEntries(NEW_KEYS.map((k) => [k, 99]))
});

for (const key of NEW_KEYS) {
  check(`${key} is a cost key`, () => {
    assert.equal(isCostKey(key), true);
    assert.equal(isCostKey(key.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase())), true, "snake_case");
    assert.equal(isCostKey(key.toUpperCase()), true, "any case");
  });
}
check("omit removes every one, at any depth, and keeps the rest", () => {
  const out = omitCostFields(sample(), false) as Record<string, unknown>;
  assert.deepEqual(out, { name: "Core tray", quantityInStock: 4, nested: { rows: [{ sku: "S1" }] } });
});
check("redact hides every one with the marker", () => {
  const out = redactCostFields(sample(), false) as Record<string, unknown> & { nested: { rows: Array<Record<string, unknown>> } };
  for (const key of NEW_KEYS) assert.equal(out[key], "hidden", key);
  assert.equal(out.nested.rows[0].totalPaid, "hidden");
  assert.equal(out.name, "Core tray");
});
check("no change for a viewer who may see money", () => {
  const value = sample();
  assert.equal(redactCostFields(value, true), value, "canSee returns the same object");
  assert.equal(omitCostFields(value, true), value);
  assert.deepEqual(shapeMoneyForRole(sample(), "ADMIN", true), sample(), "Admin with costs ON");
  assert.deepEqual(shapeMoneyForRole(sample(), "OFFICE", true), sample(), "Office with costs ON");
});
check("toggle OFF: finance roles get the marker, roles that can never see money get the keys removed", () => {
  const admin = shapeMoneyForRole(sample(), "ADMIN", false) as Record<string, unknown>;
  for (const key of NEW_KEYS) assert.equal(admin[key], "hidden", `ADMIN ${key}`);
  for (const role of ["FIELD", "STAFF", "MECHANIC"]) {
    const out = shapeMoneyForRole(sample(), role, true) as Record<string, unknown>;
    for (const key of NEW_KEYS) assert.equal(key in out, false, `${role} ${key}`);
  }
});
check("lookalike non-money names are untouched", () => {
  const value = { inventoryItemId: "i1", valueDate: "2026-12-01", usedQuantity: 3, totalQuantity: 9, paidAt: "x", outstandingCount: 2, availableQuantity: 5 };
  assert.deepEqual(omitCostFields(value, false), value);
});
check("Staff and Mechanic inventory costs: the inventory routes do not run the shapers", () => {
  for (const route of ["items/route.ts", "overview/route.ts", "suppliers/route.ts", "issues/route.ts"]) {
    const source = readFileSync(`src/app/api/inventory/${route}`, "utf8");
    assert.doesNotMatch(source, /redactCostFields|omitCostFields|shapeMoneyForRole|omitMoneyWithoutFinanceView/, `inventory/${route} is not shaped`);
  }
  assert.match(readFileSync("src/app/api/inventory/usage-requests/route.ts", "utf8"), /fieldRequester \? omitMoneyWithoutFinanceView\(body, auth\.session\.role\) : body/, "only Field's reply is shaped");
});

if (failures.length) {
  console.error(`redesign cost keys sentinel: ${failures.length} check(s) failed:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log("redesign cost keys sentinel: ok");
