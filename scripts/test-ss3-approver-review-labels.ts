// F-SS3: approvers can see Setup hours and the Needs review flag on the Approvals queue and on /spending/drilling-reports.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { buildInboxItems } from "../src/app/approvals/approvals-inbox-items";
import { formatBillingReview } from "../src/app/drilling-reports/drilling-reports-page-utils";

const spendingPage = readFileSync("src/app/spending/drilling-reports/page.tsx", "utf8");
assert.match(spendingPage, /label="Pack \/ move \/ set-up hours"/, "the spending page detail shows the set-up hours row");
assert.match(spendingPage, /formatBillingReview\(selectedReport\)/, "and the Needs review line");

const spendingApi = readFileSync("src/app/api/spending/drilling-reports/[reportId]/route.ts", "utf8");
assert.match(spendingApi, /setupHours:/, "the spending detail API carries setupHours");
assert.match(spendingApi, /billingReview:/, "the spending detail API carries the stored review flags");

const card = readFileSync("src/app/approvals/approvals-workspace-card.tsx", "utf8");
assert.match(card, /formatBillingReview/, "the Approvals detailed table shows the Needs review line");
assert.match(card, /Setup hours|set-up hours/, "the Approvals detailed table shows set-up hours");

const mid = "2026-11-25T08:00:00.000Z";
const row = {
  id: "d-flagged",
  date: mid,
  submittedAt: mid,
  holeNumber: "H7",
  totalMetersDrilled: 120,
  workHours: 9.5,
  setupHours: 2.5,
  approvalStatus: "SUBMITTED" as const,
  project: { id: "p", name: "Alpha" },
  client: { id: "c", name: "Client" },
  rig: { id: "r", rigCode: "RIG-1" },
  submittedBy: { id: "u", fullName: "Sam" },
  billingReview: { noRate: ["SETUP_HOURS"] }
};
const empty = { requisitions: [] as never[], inventory: [] as never[], inventoryBatches: [] as never[], receipts: [] as never[] };
const items = buildInboxItems({
  drilling: [row],
  ...empty,
  canDecideDrillingRow: () => true,
  canReviewRequisitionRow: () => false,
  canDecideInventoryRow: () => false
});
const cardItem = items.find((item) => item.key === "drilling-d-flagged")!;
assert.ok(cardItem.tiles?.some((tile) => tile.label === "Setup hours" && tile.value === "2.5"), "Approvals queue card shows Setup hours");
assert.match(cardItem.detail, /Needs review/, "Approvals queue card shows the Needs review flag");
assert.match(formatBillingReview(row), /Needs review: no rate in force on this date for SETUP_HOURS/);

console.log("F-SS3 approver review labels passed: Approvals queue and spending detail show Setup hours and Needs review");
