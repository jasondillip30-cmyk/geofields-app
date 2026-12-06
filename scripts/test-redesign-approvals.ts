// Redesign A slice 1 section 4: the one approvals inbox. No database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { buildInboxItems, filterInboxItems, INBOX_FILTERS, waitingLabel } from "../src/app/approvals/approvals-inbox-items";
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
assert.match(card, /const showInbox = activeTab === "all" \|\| !fullTable/, "the inbox for every filter; the old full table only on request (laptop, one queue)");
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
// REWORK (mockup round1 after/approvals-phone, approvals-desktop): what each row shows.
const d1 = admin.find((i) => i.key === "drilling-d1")!;
assert.equal(d1.heading, "Alpha");
assert.equal(d1.sub, "Client · RIG-1 · 25 Nov 2026");
assert.equal(d1.tableSub, "Client · RIG-1 · H7");
assert.deepEqual(d1.tiles, [{ label: "Hole", value: "H7" }, { label: "Metres", value: "120 m" }, { label: "Hours", value: "9.5" }]);
assert.equal(d1.value, "120 m · 9.5 h");
assert.deepEqual([d1.typeLabel, d1.shortType, d1.tone], ["Drilling report", "Report", "blue"]);
assert.equal(d1.consequence, "Approving posts revenue and listed consumables.");
const q1 = admin.find((i) => i.key === "requisition-q1")!;
const q2 = admin.find((i) => i.key === "requisition-q2")!;
assert.deepEqual([q2.typeLabel, q2.shortType, q2.tone, q2.value], ["Purchase order", "Order", "amber", "$450"]);
assert.equal(q1.value, "", "a hidden total is never printed, not even as $0");
assert.doesNotMatch(`${q1.sub} ${q1.tableSub} ${q1.value}`, /hidden|\$/i);
assert.match(q2.sub, /^REQ-2 · \$450 · 1 Dec 2026$/);
const i1 = admin.find((i) => i.key === "inventory-i1")!;
assert.deepEqual([i1.typeLabel, i1.shortType, i1.tone, i1.value], ["Inventory usage", "Stock", "grey", "1 item"]);
assert.equal(i1.heading, "Inventory usage");
assert.equal(i1.sub, "4 × Oil · RIG-1 · 1 Dec 2026");
// "5 days waiting" style ages
const now = Date.parse("2026-12-05T12:00:00Z");
assert.equal(waitingLabel(now - 5 * 86400000, now), "5 days");
assert.equal(waitingLabel(now - 1.5 * 86400000, now), "1 day");
assert.equal(waitingLabel(now - 3 * 3600000, now), "3 h");
assert.equal(waitingLabel(now - 10 * 60000, now), "Just now");
assert.equal(waitingLabel(Number.MAX_SAFE_INTEGER, now), null);
// The filter pills: All / Reports / Stock / Orders on a phone, the longer names on a laptop (mockup), Receipts only when some wait.
assert.deepEqual(INBOX_FILTERS.map((f) => [f.key, f.short, f.long]), [["all", "All", "All"], ["drilling", "Reports", "Drilling reports"], ["inventory", "Stock", "Inventory usage"], ["requisitions", "Orders", "Purchase orders"], ["receipts", "Receipts", "Receipts"]]);
assert.match(card, /<ClearPageHeader/);
assert.match(card, /waiting for you · oldest first/);
assert.match(card, /className="cl-seg/);
assert.doesNotMatch(card, /bg-black/, "no black filter chips");
assert.match(inbox, /data-testid=\{index === 0 \? "approvals-first-card"/, "the large first card");
assert.match(inbox, /cl-btn lg/, "the large blue Approve");
assert.match(inbox, /Reject…/, "the red Reject… link");
assert.match(inbox, /cl-btn light/, "the compact cards' light Approve");
assert.match(inbox, /data-testid="approvals-table"/, "the laptop table rows");
assert.doesNotMatch(inbox, /gf-btn-primary/);
console.log("redesign approvals: ok");
