// Redesign A slice 1 section 4: the one approvals inbox. Pure (no React, no fetching): turns the rows the page already loads into one oldest-first list.
// Money: a requisition's estimated total is shown only when it is a real number. The "hidden" marker is never printed here, and nothing in this file
// reads or decides who may approve: the page's own canDecide... predicates (the same ones the server enforces) are passed in.
import { formatBillingReview } from "@/app/drilling-reports/drilling-reports-page-utils";
import { formatCurrency, formatNumber } from "@/lib/utils";

import type {
  ApprovalQueueTab,
  ApprovalTab,
  DrillingApprovalRow,
  InventoryUsageApprovalRow,
  InventoryUsageBatchApprovalRow,
  ReceiptSubmissionApprovalRow,
  RequisitionApprovalRow
} from "./approvals-page-types";
import {
  formatApprovalDate,
  formatRequisitionContext,
  formatRequisitionType,
  getDrillingPendingDate,
  getInventoryBatchPendingDate,
  getInventoryPendingDate,
  getPendingAgeMeta,
  getReceiptSubmissionPendingDate,
  makeApprovalFocusRowId,
  toPendingTimestamp
} from "./approvals-page-utils";

export type InboxKind = "drilling" | "requisition" | "inventory" | "inventory-batch" | "receipt";

export interface InboxItem {
  key: string;
  kind: InboxKind;
  /** The queue tab this item belongs to (for the filter chips and the Detailed table). */
  tab: ApprovalQueueTab;
  rowId: string;
  /** Same id the tables use, so a deep link / assistant focus finds the card: `ai-focus-<kind>-<id>`. */
  focusId: string;
  kindLabel: string;
  title: string;
  detail: string;
  date: string;
  age: ReturnType<typeof getPendingAgeMeta>;
  by: string;
  sortAt: number;
  /** What the viewer may do. Filled from the page's own predicates. */
  actions: { approve: null | { label: string }; reject: boolean; review: null | "receipt" | "batch" };
  receiptHref?: string;
  // REWORK: the approved mockup's row (round1 after/approvals-phone, approvals-desktop).
  /** "Drilling report" / "Purchase order" / "Inventory usage" / "Receipt": the one pill name at every width (Scout F-RA3). */
  typeLabel: string;
  tone: "blue" | "amber" | "grey";
  /** Big line: the project (or what the request is for). */
  heading: string;
  /** Phone line under the heading. */
  sub: string;
  /** Laptop line under the heading. */
  tableSub: string;
  /** Laptop value column ("40 m · 11.0 h", "$4,500", "1 item"); "" when there is nothing to show (a hidden total stays hidden). */
  value: string;
  /** The large card's tiles (drilling reports: hole, metres, hours). */
  tiles?: Array<{ label: string; value: string }>;
  /** What approving does, under "By ..." on the large card. */
  consequence?: string;
}

export interface InboxInput {
  drilling: DrillingApprovalRow[];
  requisitions: RequisitionApprovalRow[];
  inventory: InventoryUsageApprovalRow[];
  inventoryBatches: InventoryUsageBatchApprovalRow[];
  receipts: ReceiptSubmissionApprovalRow[];
  canDecideDrillingRow: (row: DrillingApprovalRow, action: "approve" | "reject") => boolean;
  canReviewRequisitionRow: (row: RequisitionApprovalRow) => boolean;
  canDecideInventoryRow: (row: InventoryUsageApprovalRow | InventoryUsageBatchApprovalRow, action: "approve" | "issue" | "reject") => boolean;
}

export function buildInboxItems(input: InboxInput): InboxItem[] {
  const items: InboxItem[] = [];

  for (const row of input.drilling) {
    const pendingAt = getDrillingPendingDate(row);
    items.push({
      key: `drilling-${row.id}`,
      kind: "drilling",
      tab: "drilling",
      rowId: row.id,
      focusId: `ai-focus-${makeApprovalFocusRowId("drilling", row.id)}`,
      kindLabel: "Drilling report",
      title: `${row.project.name} • ${row.rig.rigCode}`,
      detail: joinDot(
        `Hole ${row.holeNumber}`,
        `${formatNumber(row.totalMetersDrilled)} m`,
        `${row.workHours.toFixed(1)} h work`,
        Number(row.setupHours ?? 0) ? `${formatNumber(Number(row.setupHours))} h set-up` : null,
        formatBillingReview(row) || null
      ),
      date: formatApprovalDate(pendingAt) ?? formatApprovalDate(row.date) ?? "-",
      typeLabel: "Drilling report",
      tone: "blue",
      heading: row.project.name,
      sub: joinDot(row.client?.name, row.rig.rigCode, formatApprovalDate(row.date) ?? formatApprovalDate(pendingAt)),
      tableSub: joinDot(row.client?.name, row.rig.rigCode, row.holeNumber),
      value: `${formatNumber(row.totalMetersDrilled)} m · ${row.workHours.toFixed(1)} h`,
      tiles: [
        { label: "Hole", value: row.holeNumber },
        { label: "Metres", value: `${formatNumber(row.totalMetersDrilled)} m` },
        { label: "Hours", value: row.workHours.toFixed(1) },
        { label: "Setup hours", value: formatNumber(Number(row.setupHours ?? 0)) },
        ...(formatBillingReview(row) ? [{ label: "Billing", value: formatBillingReview(row) }] : [])
      ],
      consequence: "Approving posts revenue and listed consumables.",
      age: getPendingAgeMeta(pendingAt),
      by: row.submittedBy?.fullName || "-",
      sortAt: toPendingTimestamp(pendingAt),
      actions: {
        approve: input.canDecideDrillingRow(row, "approve") ? { label: "Approve" } : null,
        reject: input.canDecideDrillingRow(row, "reject"),
        review: null
      }
    });
  }

  for (const row of input.requisitions) {
    const estimated = row.totals.estimatedTotalCost;
    const money = typeof estimated === "number" ? ` • ${formatCurrency(estimated)}` : "";
    const canReview = input.canReviewRequisitionRow(row);
    items.push({
      key: `requisition-${row.id}`,
      kind: "requisition",
      tab: "requisitions",
      rowId: row.id,
      focusId: `ai-focus-${makeApprovalFocusRowId("requisition", row.id)}`,
      kindLabel: "Requisition",
      title: `${row.requisitionCode} • ${formatRequisitionType(row.type)}`,
      detail: `${formatRequisitionContext(row.type, row.context, row.contextLabels)}${money}`,
      date: formatApprovalDate(row.submittedAt) ?? "-",
      typeLabel: "Purchase order",
      tone: "amber",
      heading: row.contextLabels?.projectName || row.contextLabels?.rigCode || formatRequisitionType(row.type),
      sub: joinDot(row.requisitionCode, typeof estimated === "number" ? formatCurrency(estimated) : null, formatApprovalDate(row.submittedAt)),
      tableSub: joinDot(row.requisitionCode, formatRequisitionType(row.type)),
      value: typeof estimated === "number" ? formatCurrency(estimated) : "",
      age: getPendingAgeMeta(row.submittedAt),
      by: row.submittedBy.name || "-",
      sortAt: toPendingTimestamp(row.submittedAt),
      actions: { approve: canReview ? { label: "Approve" } : null, reject: canReview, review: null }
    });
  }

  for (const row of input.inventory) {
    const pendingAt = getInventoryPendingDate(row);
    const issue = row.status === "READY_TO_ISSUE";
    items.push({
      key: `inventory-${row.id}`,
      kind: "inventory",
      tab: "inventory",
      rowId: row.id,
      focusId: `ai-focus-${makeApprovalFocusRowId("inventory", row.id)}`,
      kindLabel: "Stock use",
      title: `${formatNumber(row.quantity)} × ${row.item.name}`,
      detail: [row.project?.name, row.rig?.rigCode || row.location?.name, row.reason].filter(Boolean).join(" • "),
      date: formatApprovalDate(pendingAt) ?? "-",
      typeLabel: "Inventory usage",
      tone: "grey",
      heading: row.project?.name || "Inventory usage",
      sub: joinDot(`${formatNumber(row.quantity)} × ${row.item.name}`, row.rig?.rigCode || row.location?.name, formatApprovalDate(pendingAt)),
      tableSub: joinDot(`${formatNumber(row.quantity)} × ${row.item.name}`, row.rig?.rigCode ? `for ${row.rig.rigCode}` : row.location?.name),
      value: "1 item",
      age: getPendingAgeMeta(pendingAt),
      by: row.requestedBy?.fullName || "-",
      sortAt: toPendingTimestamp(pendingAt),
      actions: {
        approve: input.canDecideInventoryRow(row, issue ? "issue" : "approve") ? { label: issue ? "Issue item" : "Approve" } : null,
        reject: input.canDecideInventoryRow(row, "reject"),
        review: null
      }
    });
  }

  for (const row of input.inventoryBatches) {
    const pendingAt = getInventoryBatchPendingDate(row);
    items.push({
      key: `inventory-batch-${row.id}`,
      kind: "inventory-batch",
      tab: "inventory",
      rowId: row.id,
      focusId: `ai-focus-${makeApprovalFocusRowId("inventory", row.id)}`,
      kindLabel: "Stock use (batch)",
      title: row.batchCode,
      detail: [`${formatNumber(row.summary.lineCount)} lines, qty ${formatNumber(row.summary.totalQuantity)}`, row.project?.name, row.rig?.rigCode || row.location?.name].filter(Boolean).join(" • "),
      date: formatApprovalDate(pendingAt) ?? "-",
      typeLabel: "Inventory usage",
      tone: "grey",
      heading: row.project?.name || "Inventory usage",
      sub: joinDot(itemCount(row.summary.lineCount), row.rig?.rigCode || row.location?.name, formatApprovalDate(pendingAt)),
      tableSub: joinDot(row.batchCode, row.rig?.rigCode ? `for ${row.rig.rigCode}` : row.location?.name),
      value: itemCount(row.summary.lineCount),
      age: getPendingAgeMeta(pendingAt),
      by: row.requestedBy?.fullName || "-",
      sortAt: toPendingTimestamp(pendingAt),
      actions: {
        approve: null,
        reject: false,
        review: input.canDecideInventoryRow(row, "approve") || input.canDecideInventoryRow(row, "reject") ? "batch" : null
      }
    });
  }

  for (const row of input.receipts) {
    const pendingAt = getReceiptSubmissionPendingDate(row);
    items.push({
      key: `receipt-${row.id}`,
      kind: "receipt",
      tab: "receipts",
      rowId: row.id,
      focusId: `ai-focus-${makeApprovalFocusRowId("receipt", row.id)}`,
      kindLabel: "Receipt",
      title: row.summary.supplierName || "Receipt",
      detail: [row.summary.receiptNumber ? `No. ${row.summary.receiptNumber}` : null, row.classification.contextLabel, formatCurrency(row.summary.total || 0)].filter(Boolean).join(" • "),
      date: formatApprovalDate(pendingAt) ?? formatApprovalDate(row.reportDate) ?? "-",
      typeLabel: "Receipt",
      tone: "grey",
      heading: row.summary.supplierName || "Receipt",
      sub: joinDot(row.summary.receiptNumber ? `No. ${row.summary.receiptNumber}` : null, row.classification.contextLabel, formatApprovalDate(pendingAt) ?? formatApprovalDate(row.reportDate)),
      tableSub: joinDot(row.summary.receiptNumber ? `No. ${row.summary.receiptNumber}` : null, row.classification.contextLabel),
      value: formatCurrency(row.summary.total || 0),
      age: getPendingAgeMeta(pendingAt),
      by: "",
      sortAt: toPendingTimestamp(pendingAt),
      actions: { approve: null, reject: false, review: "receipt" },
      receiptHref: `/purchasing/receipt-follow-up?submissionId=${encodeURIComponent(row.id)}`
    });
  }

  // Scout F-RA3: what the viewer can act on comes first (so the large first card always has an action), then the view-only items; each part
  // oldest first across every queue; ties keep a stable kind order.
  return items.sort((a, b) => Number(!isActionable(a)) - Number(!isActionable(b)) || a.sortAt - b.sortAt || a.key.localeCompare(b.key));
}

/** The viewer can approve, reject or review this item (not "View only"). */
export function isActionable(item: Pick<InboxItem, "actions">): boolean {
  return Boolean(item.actions.approve || item.actions.reject || item.actions.review);
}

/** "all" shows every queue; a queue key filters the same list down to that queue. */
export function filterInboxItems(items: InboxItem[], tab: ApprovalTab): InboxItem[] {
  return tab === "all" ? items : items.filter((item) => item.tab === tab);
}

function joinDot(...parts: Array<string | null | undefined>): string {
  return parts.filter((part): part is string => Boolean(part && part.trim())).join(" · ");
}

function itemCount(n: number): string {
  return `${formatNumber(n)} ${n === 1 ? "item" : "items"}`;
}

/** "5 days" / "1 day" / "3 h" / "Just now" since the item started waiting; null when the time is unknown. */
export function waitingLabel(sortAt: number, now = Date.now()): string | null {
  if (!Number.isFinite(sortAt) || sortAt === Number.MAX_SAFE_INTEGER) return null;
  const hours = Math.max(0, (now - sortAt) / 3600000);
  if (hours < 1) return "Just now";
  if (hours < 24) return `${Math.floor(hours)} h`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"}`;
}

/**
 * The filter pills. Scout F-RA3: one name per queue at every width (the laptop mockup's names, the same words as the card pills); on a phone the
 * row scrolls sideways. Receipts shows only when some are waiting.
 */
export const INBOX_FILTERS: Array<{ key: ApprovalTab; label: string }> = [
  { key: "all", label: "All" },
  { key: "drilling", label: "Drilling reports" },
  { key: "inventory", label: "Inventory usage" },
  { key: "requisitions", label: "Purchase orders" },
  { key: "receipts", label: "Receipts" }
];
