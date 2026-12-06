// Scout F-RA2 and F-RA3 (qa/redesign-a-ff390f4.md): the approvals inbox. No database.
//  F-RA2  the Approvals badge (sidebar and phone tab bar) refreshes after an approve / reject / batch action, not only on the next page load.
//  F-RA3  the first (large) inbox card is always one the viewer can act on; view-only items go after the actionable ones (each part oldest first).
//         One name per queue at every width: the filter pills and the card pills use the same words on a phone and a laptop.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { buildInboxItems, INBOX_FILTERS } from "../src/app/approvals/approvals-inbox-items";

const failures: string[] = [];
const check = (label: string, fn: () => void) => {
  try { fn(); } catch (error) { failures.push(`${label}: ${(error as Error).message.split("\n")[0]}`); }
};

const old = "2026-11-20T08:00:00.000Z";
const mid = "2026-11-25T08:00:00.000Z";
const recent = "2026-12-01T08:00:00.000Z";
const drilling = [{ id: "d1", date: mid, submittedAt: mid, holeNumber: "H7", totalMetersDrilled: 120, workHours: 9.5, approvalStatus: "SUBMITTED", project: { id: "p", name: "Alpha" }, client: { id: "c", name: "Client" }, rig: { id: "r", rigCode: "RIG-1" }, submittedBy: { id: "u", fullName: "Sam" } }] as never[];
const req = (id: string, at: string) => ({ id, requisitionCode: `REQ-${id}`, type: "PROJECT_PURCHASE", status: "SUBMITTED", liveProjectSpendType: null, submittedAt: at, category: "x", subcategory: null, context: { clientId: null, projectId: null, rigId: null, maintenanceRequestId: null }, totals: { estimatedTotalCost: 450, approvedTotalCost: 0, actualPostedCost: 0 }, submittedBy: { userId: "u2", name: "Pat", role: "OFFICE" } });
const requisitions = [req("q1", old), req("q2", recent)] as never[];
const inventory = [{ id: "i1", quantity: 4, reason: "Service", status: "READY_TO_ISSUE", createdAt: recent, requestedForDate: null, item: { id: "it", name: "Oil", sku: "S" }, project: null, rig: { id: "r", rigCode: "RIG-1" }, maintenanceRequest: null, location: null, requestedBy: { id: "u", fullName: "Mo", role: "MECHANIC" } }] as never[];
const input = { drilling, requisitions, inventory, inventoryBatches: [] as never[], receipts: [] as never[] };

// F-RA3: Office may approve reports and stock but only view purchase orders. The oldest item (q1) is view-only.
const office = buildInboxItems({ ...input, canDecideDrillingRow: () => true, canReviewRequisitionRow: () => false, canDecideInventoryRow: () => true });
const actionable = (i: (typeof office)[number]) => Boolean(i.actions.approve || i.actions.review || i.actions.reject);
check("F-RA3 first card is actionable", () => assert.ok(actionable(office[0]), `first is ${office[0].key} (${office[0].typeLabel}), view only`));
check("F-RA3 actionable first, then view only, each oldest first", () =>
  assert.deepEqual(office.map((i) => i.key), ["drilling-d1", "inventory-i1", "requisition-q1", "requisition-q2"]));
// after the top report is approved (gone from the list), the next actionable item is first, not the older view-only order
const afterApprove = buildInboxItems({ ...input, drilling: [] as never[], canDecideDrillingRow: () => true, canReviewRequisitionRow: () => false, canDecideInventoryRow: () => true });
check("F-RA3 after an approve the hero is still actionable", () => assert.equal(afterApprove[0].key, "inventory-i1"));
// when everyone can act, it stays plain oldest first
const admin = buildInboxItems({ ...input, canDecideDrillingRow: () => true, canReviewRequisitionRow: () => true, canDecideInventoryRow: () => true });
check("F-RA3 all actionable: oldest first", () => assert.deepEqual(admin.map((i) => i.key), ["requisition-q1", "drilling-d1", "inventory-i1", "requisition-q2"]));

// F-RA3: one name per queue, every width.
check("F-RA3 one card name per queue", () => {
  for (const item of admin) assert.ok(!("shortType" in item), `${item.key} has no second (phone) name`);
  assert.deepEqual([...new Set(admin.map((i) => `${i.kind}:${i.typeLabel}`))].sort(), ["drilling:Drilling report", "inventory:Inventory usage", "requisition:Purchase order"]);
});
check("F-RA3 one filter name per queue", () =>
  assert.deepEqual(INBOX_FILTERS.map((f) => [f.key, (f as { label?: string }).label, "short" in f || "long" in f]), [
    ["all", "All", false], ["drilling", "Drilling reports", false], ["inventory", "Inventory usage", false], ["requisitions", "Purchase orders", false], ["receipts", "Receipts", false]
  ]));
const card = readFileSync("src/app/approvals/approvals-workspace-card.tsx", "utf8");
const inbox = readFileSync("src/app/approvals/approvals-inbox.tsx", "utf8");
check("F-RA3 filter pills: same text at every width", () => {
  assert.doesNotMatch(card, /filter\.short|filter\.long/, "no width-specific pill text");
  assert.match(card, /\{filter\.label\}/);
});
check("F-RA3 cards: same pill text on phone and laptop", () => {
  assert.doesNotMatch(inbox, /shortType/);
  assert.equal((inbox.match(/\{item\.typeLabel\}/g) ?? []).length >= 3, true, "laptop row, phone compact card and large card all print typeLabel");
});

// F-RA2: the badge listens for an approvals change, and every action on the page announces one.
const hook = readFileSync("src/components/clear/use-approvals-count.ts", "utf8");
const page = readFileSync("src/app/approvals/page.tsx", "utf8");
check("F-RA2 badge hook refetches on the approvals-changed event", () => {
  assert.match(hook, /export const APPROVALS_CHANGED_EVENT = "gf:approvals-changed"/);
  assert.match(hook, /export function emitApprovalsChanged\(\)/);
  assert.match(hook, /addEventListener\(APPROVALS_CHANGED_EVENT/);
  assert.match(hook, /removeEventListener\(APPROVALS_CHANGED_EVENT/);
});
check("F-RA2 the page announces a change after each action", () => {
  const refresh = page.slice(page.indexOf("const refreshApprovalsWorkspace = useCallback"), page.indexOf("useEffect(() => {\n    void refreshApprovalsWorkspace(false);"));
  assert.match(refresh, /if \(queues\) emitApprovalsChanged\(\)/, "refresh after an action (queues=true) tells the badge");
  assert.ok((page.match(/await refreshApprovalsWorkspace\(\);/g) ?? []).length >= 4, "every action path refreshes with queues");
});

if (failures.length) {
  console.error(`redesign approvals (Scout): ${failures.length} check(s) failed:\n- ${failures.join("\n- ")}`);
  process.exit(1);
}
console.log("redesign approvals (Scout F-RA2, F-RA3): ok");
