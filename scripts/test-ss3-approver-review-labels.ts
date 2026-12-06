// F-SS3: approvers can see Setup hours and the Needs review flag on the Approvals queue and on /spending/drilling-reports.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { buildInboxItems } from "../src/app/approvals/approvals-inbox-items";
import { formatBillingReview } from "../src/app/drilling-reports/drilling-reports-page-utils";

const spendingPage = readFileSync("src/app/spending/drilling-reports/page.tsx", "utf8");
assert.match(spendingPage, /label="Pack \/ move \/ set-up hours"/, "the spending page detail shows the set-up hours row");
assert.match(spendingPage, /formatBillingReview\(selectedReport\)/, "and the Needs review line");
assert.match(spendingPage, /approvalStatus: "SUBMITTED"|approvalStatus=SUBMITTED|approvalStatus", "SUBMITTED"/, "pending reports are loaded from the existing SUBMITTED drilling-reports API");
assert.match(spendingPage, /Pending approval/, "pending rows are labelled Pending approval");
assert.match(spendingPage, /canAccess\(role, "drilling:view"\)/, "pending rows are only fetched for a role that can already view drilling reports");
const pendingCardStart = spendingPage.indexOf('title="Pending approval"');
const approvedCardStart = spendingPage.indexOf('title="Drilling reports"', pendingCardStart + 1);
const pendingCard = pendingCardStart >= 0 && approvedCardStart > pendingCardStart
  ? spendingPage.slice(pendingCardStart, approvedCardStart)
  : "";
assert.ok(pendingCard, "the spending page has a Pending approval section");
assert.doesNotMatch(pendingCard, /setSelectedReportId|onRowClick/, "pending rows do not open the spending detail (that API 404s while a report is pending)");
const pendingLoaderStart = spendingPage.indexOf("const loadPending");
const pendingLoaderEnd = spendingPage.indexOf("}, [canViewPending", pendingLoaderStart);
const pendingLoader = pendingLoaderStart >= 0 && pendingLoaderEnd > pendingLoaderStart
  ? spendingPage.slice(pendingLoaderStart, pendingLoaderEnd)
  : "";
assert.ok(pendingLoader.includes('approvalStatus: "SUBMITTED"') || pendingLoader.includes("approvalStatus=SUBMITTED") || pendingLoader.includes('approvalStatus", "SUBMITTED"'), "loadPending uses the existing SUBMITTED list");
assert.doesNotMatch(pendingLoader, /billableAmount/, "pending rows do not read or show billableAmount");

const spendingApi = readFileSync("src/app/api/spending/drilling-reports/[reportId]/route.ts", "utf8");
assert.match(spendingApi, /setupHours:/, "the spending detail API carries setupHours");
assert.match(spendingApi, /billingReview:/, "the spending detail API carries the stored review flags");
assert.match(
  readFileSync("src/app/api/spending/drilling-reports/route.ts", "utf8"),
  /withFinancialDrillReportApproval/,
  "the approved spending list API is unchanged (approved-only)"
);

const card = readFileSync("src/app/approvals/approvals-workspace-card.tsx", "utf8");
assert.match(card, /formatBillingReview/, "the Approvals detailed table shows the Needs review line");
assert.match(card, /Setup hours|set-up hours/, "the Approvals detailed table shows set-up hours");

const inbox = readFileSync("src/app/approvals/approvals-inbox.tsx", "utf8");
const tableStart = inbox.indexOf('data-testid="approvals-table"');
const afterTable = inbox.indexOf('\n  return (\n    <ul data-testid="approvals-inbox">');
const laptopBlock = tableStart >= 0 && afterTable > tableStart ? inbox.slice(tableStart, afterTable) : "";
assert.ok(laptopBlock.includes("{item.value}"), "the default desktop queue still has the value column");
assert.match(laptopBlock, /Setup hours/, "the default desktop Approvals row shows Setup hours");
assert.match(laptopBlock, /Billing|Needs review/, "and the Needs review flag");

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

console.log("F-SS3 approver review labels passed: Approvals queue (including the default desktop row) and spending list/detail show Setup hours and Needs review");
