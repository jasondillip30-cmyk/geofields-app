// Redesign A slice 1 section 4: the one approvals inbox. No database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { buildInboxItems, filterInboxItems } from "../src/app/approvals/approvals-inbox-items";
import { formatApprovalDate, formatReceiptSubmissionDate, parseApprovalTab, APPROVAL_TABS } from "../src/app/approvals/approvals-page-utils";

// Dates: "2 Dec 2026", never ISO.
assert.equal(formatApprovalDate("2026-12-02T10:00:00.000Z"), "2 Dec 2026");
assert.equal(formatApprovalDate("2026-01-09"), "9 Jan 2026");
assert.equal(formatApprovalDate("2026-12-31T23:59:59Z"), "31 Dec 2026", "UTC day, same as the old ISO text, so no row changes date");
assert.equal(formatApprovalDate(null), null);
assert.equal(formatApprovalDate("nope"), null);
assert.equal(formatReceiptSubmissionDate("2026-12-02T01:00:00Z", null), "2 Dec 2026");
assert.equal(formatReceiptSubmissionDate(null, null), "-");

// Tabs: "all" is a valid tab and is the default; the four queue tabs are unchanged.
assert.equal(parseApprovalTab("all"), "all");
assert.equal(APPROVAL_TABS.length, 4);

const old = "2026-11-20T08:00:00.000Z";
const mid = "2026-11-25T08:00:00.000Z";
const recent = "2026-12-01T08:00:00.000Z";
const drilling = [{ id: "d1", date: mid, submittedAt: mid, holeNumber: "H7", totalMetersDrilled: 120, workHours: 9.5, approvalStatus: "SUBMITTED", project: { id: "p", name: "Alpha" }, client: { id: "c", name: "Client" }, rig: { id: "r", rigCode: "RIG-1" }, submittedBy: { id: "u", fullName: "Sam" } }] as never[];
const requisitions = [{ id: "q1", requisitionCode: "REQ-1", type: "PROJECT_PURCHASE", status: "SUBMITTED", liveProjectSpendType: null, submittedAt: old, category: "x", subcategory: null, context: { clientId: null, projectId: null, rigId: null, maintenanceRequestId: null }, totals: { estimatedTotalCost: "hidden", approvedTotalCost: "hidden", actualPostedCost: "hidden" }, submittedBy: { userId: "u2", name: "Pat", role: "OFFICE" } },
  { id: "q2", requisitionCode: "REQ-2", type: "PROJECT_PURCHASE", status: "SUBMITTED", liveProjectSpendType: null, submittedAt: recent, category: "x", subcategory: null, context: { clientId: null, projectId: null, rigId: null, maintenanceRequestId: null }, totals: { estimatedTotalCost: 450, approvedTotalCost: 0, actualPostedCost: 0 }, submittedBy: { userId: "u2", name: "Pat", role: "OFFICE" } }] as never[];
const inventory = [{ id: "i1", quantity: 4, reason: "Service", status: "READY_TO_ISSUE", createdAt: recent, requestedForDate: null, item: { id: "it", name: "Oil", sku: "S" }, project: null, rig: { id: "r", rigCode: "RIG-1" }, maintenanceRequest: null, location: null, requestedBy: { id: "u", fullName: "Mo", role: "MECHANIC" } }] as never[];
const base = { drilling, requisitions, inventory, inventoryBatches: [] as never[], receipts: [] as never[] };

const admin = buildInboxItems({ ...base, canDecideDrillingRow: () => true, canReviewRequisitionRow: () => true, canDecideInventoryRow: () => true });
assert.deepEqual(admin.map((i) => i.key), ["requisition-q1", "drilling-d1", "inventory-i1", "requisition-q2"], "one list, every queue, oldest first");
assert.deepEqual(admin.find((i) => i.key === "drilling-d1")!.actions, { approve: { label: "Approve" }, reject: true, review: null });
assert.equal(admin.find((i) => i.key === "inventory-i1")!.actions.approve?.label, "Issue item");
assert.equal(admin.find((i) => i.key === "drilling-d1")!.date, "25 Nov 2026");
for (const item of admin) assert.doesNotMatch(`${item.date} ${item.detail}`, /\d{4}-\d{2}-\d{2}/, "no ISO date text");
// Money: a hidden total is never printed; a real one is.
assert.doesNotMatch(admin.find((i) => i.key === "requisition-q1")!.detail, /hidden|\$/i);
assert.match(admin.find((i) => i.key === "requisition-q2")!.detail, /\$450/);

// Buttons follow the page's own predicates: a viewer who cannot decide gets no Approve and no Reject.
const viewOnly = buildInboxItems({ ...base, canDecideDrillingRow: () => false, canReviewRequisitionRow: () => false, canDecideInventoryRow: () => false });
for (const item of viewOnly) assert.deepEqual(item.actions, { approve: null, reject: false, review: null });
const rejectOnly = buildInboxItems({ ...base, canDecideDrillingRow: (_r, a) => a === "reject", canReviewRequisitionRow: () => false, canDecideInventoryRow: () => false });
assert.deepEqual(rejectOnly.find((i) => i.key === "drilling-d1")!.actions, { approve: null, reject: true, review: null });

// Filter chips filter the same list.
assert.deepEqual(filterInboxItems(admin, "all").length, 4);
assert.deepEqual(filterInboxItems(admin, "requisitions").map((i) => i.key), ["requisition-q1", "requisition-q2"]);
assert.deepEqual(filterInboxItems(admin, "receipts"), []);

// Wiring: the inbox is the default, Approve is solid, Reject is a text link, the reason box only on Reject, <= 5 columns, no ISO slices.
const card = readFileSync("src/app/approvals/approvals-workspace-card.tsx", "utf8");
const page = readFileSync("src/app/approvals/page.tsx", "utf8");
const inbox = readFileSync("src/app/approvals/approvals-inbox.tsx", "utf8");
assert.match(page, /parseApprovalTab\(searchParams\.get\("tab"\)\) \?\? "all"/, "default tab is the one inbox");
assert.match(card, /activeTab === "all" \|\| density === "simple"/, "inbox for All, and for every queue in Simple");
assert.doesNotMatch(card, /toISOString\(\)\.slice\(0, 10\)/, "no ISO dates in the card");
for (const match of card.matchAll(/columns=\{(\[[^\]]*\])\}/g)) {
  assert.ok((JSON.parse(match[1].replace(/'/g, '"')) as string[]).length <= 5, `table has about 5 columns: ${match[1]}`);
}
assert.doesNotMatch(card, /border border-red-200 px-2 py-1/, "Reject is no longer a bordered button");
assert.doesNotMatch(card, /emerald-200/, "Approve / Issue item is no longer a green outline");
assert.match(inbox, /Confirm reject/);
assert.match(inbox, /isRejecting \? \(/, "the reason box exists only in the rejecting state");
// the permission predicates the page passes are still the ones the buttons use
assert.match(card, /canDecideDrillingRow,\s*canReviewRequisitionRow,\s*canDecideInventoryRow/);
console.log("redesign approvals: ok");
