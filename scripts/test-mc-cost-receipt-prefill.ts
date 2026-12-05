// F-CT7b: with costs OFF the requisition estimates reach receipt intake as "hidden". They must never be prefilled as 0: money fields stay BLANK so the user types the actual
// receipt amount. Pure mapping check (no database) plus a wiring check on the page. Costs ON keeps the old prefill. SYNTHETIC data only.
import assert from "node:assert/strict";
import fs from "node:fs";

import {
  isRequisitionCostHidden,
  mapRequisitionLineItems,
  resolveRequisitionEstimatedTotal
} from "../src/components/inventory/receipt-intake-review-state-domain";
import { keepHiddenMoney } from "../src/lib/cost-visibility";

type Req = NonNullable<Parameters<typeof mapRequisitionLineItems>[0]>;

const base = {
  id: "req-1", requisitionCode: "REQ-1", type: "INVENTORY_STOCK_UP", category: "Materials", subcategory: null, requestedVendorName: null, stockLocationId: null
} as const;
const shown = { ...base, lineItems: [{ id: "l1", description: "Seal kit", quantity: 4, estimatedUnitCost: 25, estimatedTotalCost: 100, notes: null }], totals: { estimatedTotalCost: 100, approvedTotalCost: 100, actualPostedCost: 0 } } as unknown as Req;
const hidden = { ...base, lineItems: [{ id: "l1", description: "Seal kit", quantity: 4, estimatedUnitCost: "hidden", estimatedTotalCost: "hidden", notes: null }], totals: { estimatedTotalCost: "hidden", approvedTotalCost: "hidden", actualPostedCost: "hidden" } } as unknown as Req;

// costs ON: unchanged prefill
assert.equal(isRequisitionCostHidden(shown), false);
const onLines = mapRequisitionLineItems(shown, "INVENTORY_PURCHASE");
assert.equal(onLines.length, 1);
assert.equal(onLines[0].unitPrice, "25", "costs ON: unit price prefilled");
assert.equal(onLines[0].lineTotal, "100", "costs ON: line total prefilled");
assert.equal(onLines[0].quantity, "4");
assert.equal(resolveRequisitionEstimatedTotal(shown), 100, "costs ON: requisition total used");

// costs OFF: blank, never "0", quantity and description untouched
assert.equal(isRequisitionCostHidden(hidden), true);
const offLines = mapRequisitionLineItems(hidden, "INVENTORY_PURCHASE");
assert.equal(offLines.length, 1);
assert.equal(offLines[0].unitPrice, "", "hidden: unit price is blank, not 0");
assert.equal(offLines[0].lineTotal, "", "hidden: line total is blank, not 0");
assert.notEqual(offLines[0].unitPrice, "0");
assert.notEqual(offLines[0].lineTotal, "0");
assert.equal(offLines[0].description, "Seal kit");
assert.equal(offLines[0].quantity, "4");
assert.equal(resolveRequisitionEstimatedTotal(hidden), 0, "hidden: no requisition total is prefilled (0 means none; receipt total/subtotal keep the scanned value)");
// a requisition with only the totals hidden, or only one line field hidden, is also treated as hidden (no partial prefill)
assert.equal(isRequisitionCostHidden({ ...shown, totals: { ...shown.totals, estimatedTotalCost: "hidden" } } as unknown as Req), true);
assert.equal(mapRequisitionLineItems({ ...shown, lineItems: [{ ...shown.lineItems![0], estimatedTotalCost: "hidden" }] } as unknown as Req, "EXPENSE_ONLY")[0].lineTotal, "");
assert.equal(isRequisitionCostHidden(null), false);

// the page keeps "hidden" instead of turning it into 0
assert.equal(keepHiddenMoney("hidden"), "hidden");
assert.equal(keepHiddenMoney(undefined), 0);
assert.equal(keepHiddenMoney("12.5"), 12.5);
assert.equal(keepHiddenMoney(null), 0);
const page = fs.readFileSync("src/app/inventory/receipt-intake/page.tsx", "utf8");
assert.match(page, /estimatedUnitCost: keepHiddenMoney\(line\?\.estimatedUnitCost\)/);
assert.match(page, /estimatedTotalCost: keepHiddenMoney\(entry\.totals\?\.estimatedTotalCost\)/);
assert.doesNotMatch(page, /Number\(line\?\.estimated(Unit|Total)Cost \|\| 0\)/, "the page no longer maps a hidden estimate to 0");
const comparison = fs.readFileSync("src/components/inventory/receipt-intake-comparison.ts", "utf8");
assert.match(comparison, /compareCosts && !isRequisitionCostHidden\(initialRequisition\)/, "line cost comparison skipped when the requisition costs are hidden");

console.log("cost receipt prefill passed: hidden requisition estimates are blank (never 0) in the receipt intake prefill, costs ON unchanged");
