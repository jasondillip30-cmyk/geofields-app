import assert from "node:assert/strict";

import { resolveReceiptCommitNotice } from "../src/components/inventory/receipt-intake-commit-notice";

const stockReceipt = {
  receiptClassification: "INVENTORY_PURCHASE",
  receiptPurpose: "INVENTORY_PURCHASE",
  requisitionType: "INVENTORY_STOCK_UP"
} as const;
const stockWarning = "No valid inventory-action lines were available for stock-in creation.";
const stockPosting: Parameters<typeof resolveReceiptCommitNotice>[0] = {
  receipt: stockReceipt,
  movementCount: 0,
  totalValue: 100,
  allocationStatus: "ALLOCATED",
  allocationMessage: "",
  outcomeReasons: [stockWarning],
  auto: false
};

for (const receipt of [
  { ...stockReceipt, receiptClassification: "EXPENSE_ONLY" },
  { ...stockReceipt, receiptPurpose: "BUSINESS_EXPENSE_ONLY" },
  { ...stockReceipt, requisitionType: "PROJECT_SERVICE" }
] as const) {
  assert.deepEqual(resolveReceiptCommitNotice({ ...stockPosting, receipt }), {
    tone: "SUCCESS",
    message: null
  });
}

assert.deepEqual(resolveReceiptCommitNotice(stockPosting), {
  tone: "WARNING",
  message: stockWarning
});

assert.deepEqual(resolveReceiptCommitNotice({ ...stockPosting, outcomeReasons: [] }), {
  tone: "WARNING",
  message:
    "Receipt saved as evidence only. No stock-in movement was created because all lines were set to evidence-only or skipped."
});

console.log("Receipt commit notice: expense-only suppresses the stock-in warning; stock-in still warns.");
