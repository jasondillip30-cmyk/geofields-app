// Redesign A slice 1 section 4: the one approvals inbox. Pure (no React, no fetching): turns the rows the page already loads into one oldest-first list.
// Money: a requisition's estimated total is shown only when it is a real number. The "hidden" marker is never printed here, and nothing in this file
// reads or decides who may approve: the page's own canDecide... predicates (the same ones the server enforces) are passed in.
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
      detail: `Hole ${row.holeNumber} • ${formatNumber(row.totalMetersDrilled)} m • ${row.workHours.toFixed(1)} h work`,
      date: formatApprovalDate(pendingAt) ?? formatApprovalDate(row.date) ?? "-",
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
      age: getPendingAgeMeta(pendingAt),
      by: "",
      sortAt: toPendingTimestamp(pendingAt),
      actions: { approve: null, reject: false, review: "receipt" },
      receiptHref: `/purchasing/receipt-follow-up?submissionId=${encodeURIComponent(row.id)}`
    });
  }

  // Oldest first across every queue; ties keep a stable kind order.
  return items.sort((a, b) => a.sortAt - b.sortAt || a.key.localeCompare(b.key));
}

/** "all" shows every queue; a queue key filters the same list down to that queue. */
export function filterInboxItems(items: InboxItem[], tab: ApprovalTab): InboxItem[] {
  return tab === "all" ? items : items.filter((item) => item.tab === tab);
}
