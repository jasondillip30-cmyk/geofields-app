import Link from "next/link";
import { useState } from "react";

import { useViewDensity } from "@/components/layout/view-density-provider";

import { WorkflowAssistPanel, type WorkflowAssistModel } from "@/components/layout/workflow-assist-panel";
import { ListPager, type ListPagerProps } from "@/components/ui/list-pager";
import { DataTable } from "@/components/ui/table";
import { formatMoneyOrHidden } from "@/lib/cost-visibility";
import { formatBillingReview } from "@/app/drilling-reports/drilling-reports-page-utils";
import { formatCurrency, formatNumber } from "@/lib/utils";

import type {
  ApprovalTab,
  DrillingApprovalRow,
  InventoryUsageBatchApprovalRow,
  InventoryUsageApprovalRow,
  ReceiptSubmissionApprovalRow,
  RequisitionApprovalRow
} from "./approvals-page-types";
import { ApprovalsInbox } from "./approvals-inbox";
import { buildInboxItems, filterInboxItems, INBOX_FILTERS, type InboxItem } from "./approvals-inbox-items";
import { ClearPageHeader } from "@/components/clear/page-header";
import {
  APPROVAL_SECTION_IDS,
  APPROVAL_TABS,
  StatusBadge,
  formatApprovalDate,
  formatLiveProjectSpendType,
  formatReceiptSubmissionDate,
  formatRequisitionContext,
  formatRequisitionType,
  getInventoryBatchPendingDate,
  getDrillingPendingDate,
  getInventoryPendingDate,
  getPendingAgeMeta,
  getReceiptSubmissionPendingDate,
  makeApprovalFocusRowId
} from "./approvals-page-utils";

interface PendingSummary {
  counts: {
    drilling: number;
    requisitions: number;
    receiptSubmissions: number;
    inventoryUsage: number;
  };
  total: number;
  buckets: {
    under24: number;
    over24: number;
    over3d: number;
  };
}

export interface ApprovalsWorkspaceCardProps {
  activeTab: ApprovalTab;
  approvalWorkflowAssist: WorkflowAssistModel | null;
  actingRowId: string | null;
  canManageDrillingApprovals: boolean;
  canDecideDrillingRow: (row: DrillingApprovalRow, action: "approve" | "reject") => boolean;
  canManageInventoryApprovals: boolean;
  canDecideInventoryRow: (
    row: InventoryUsageApprovalRow | InventoryUsageBatchApprovalRow,
    action: "approve" | "issue" | "reject"
  ) => boolean;
  canReviewRequisitionRow: (row: RequisitionApprovalRow) => boolean;
  focusedRowId: string | null;
  focusedSectionId: string | null;
  highValueReceiptThreshold: number;
  inventoryNotes: Record<string, string>;
  inventoryRowWarnings: Record<string, string>;
  loading: boolean;
  pendingSummary: PendingSummary;
  requisitionNotes: Record<string, string>;
  drillingNotes: Record<string, string>;
  sortedDrillingRows: DrillingApprovalRow[];
  sortedInventoryBatchRows: InventoryUsageBatchApprovalRow[];
  sortedInventoryRows: InventoryUsageApprovalRow[];
  sortedReceiptSubmissionRows: ReceiptSubmissionApprovalRow[];
  sortedRequisitionRows: RequisitionApprovalRow[];
  drillingPager?: Omit<ListPagerProps, "noun">;
  requisitionPager?: Omit<ListPagerProps, "noun">;
  onDrillingNoteChange: (rowId: string, value: string) => void;
  onDrillingStatus: (rowId: string, action: "approve" | "reject") => void;
  onOpenInventoryBatchReview: (batchId: string) => void;
  onInventoryNoteChange: (rowId: string, value: string) => void;
  onInventoryStatus: (rowId: string, action: "approve" | "issue" | "reject") => void;
  onRequisitionNoteChange: (rowId: string, value: string) => void;
  onRequisitionStatus: (rowId: string, action: "approve" | "reject") => void;
  onTabChange: (tab: ApprovalTab) => void;
}

export function ApprovalsWorkspaceCard({
  activeTab,
  approvalWorkflowAssist,
  actingRowId,
  canManageDrillingApprovals,
  canDecideDrillingRow,
  canManageInventoryApprovals,
  canDecideInventoryRow,
  canReviewRequisitionRow,
  focusedRowId,
  focusedSectionId,
  highValueReceiptThreshold,
  inventoryNotes,
  inventoryRowWarnings,
  loading,
  pendingSummary,
  requisitionNotes,
  drillingNotes,
  sortedDrillingRows,
  sortedInventoryBatchRows,
  sortedInventoryRows,
  sortedReceiptSubmissionRows,
  sortedRequisitionRows,
  drillingPager,
  requisitionPager,
  onDrillingNoteChange,
  onDrillingStatus,
  onOpenInventoryBatchReview,
  onInventoryNoteChange,
  onInventoryStatus,
  onRequisitionNoteChange,
  onRequisitionStatus,
  onTabChange
}: ApprovalsWorkspaceCardProps) {
  const [openRejectionRows, setOpenRejectionRows] = useState<Set<string>>(() => new Set());
  const { density } = useViewDensity();
  const counts: Record<ApprovalTab, number> = {
    all: pendingSummary.total,
    requisitions: pendingSummary.counts.requisitions,
    drilling: pendingSummary.counts.drilling,
    inventory: pendingSummary.counts.inventoryUsage,
    receipts: pendingSummary.counts.receiptSubmissions
  };
  const queueTabs: Array<{ key: ApprovalTab; label: string }> = [{ key: "all", label: "All waiting" }, ...APPROVAL_TABS];
  const activeLabel = queueTabs.find(({ key }) => key === activeTab)?.label;
  // REWORK: the mockup filter pills (All / Reports / Stock / Orders; Receipts only when some wait).
  const filters = INBOX_FILTERS.filter((filter) => filter.key !== "receipts" || counts.receipts > 0 || activeTab === "receipts");
  // The old per-queue tables stay one click away on a laptop ("Full table"), for the columns the inbox rows leave out.
  const [fullTable, setFullTable] = useState(false);

  // One inbox (Redesign A section 4, reworked to the mockup): every filter is the same oldest-first inbox; a single queue's full table only on request.
  const showInbox = activeTab === "all" || !fullTable;
  const inboxItems = showInbox
    ? filterInboxItems(
        buildInboxItems({
          drilling: sortedDrillingRows,
          requisitions: sortedRequisitionRows,
          inventory: sortedInventoryRows,
          inventoryBatches: sortedInventoryBatchRows,
          receipts: sortedReceiptSubmissionRows,
          canDecideDrillingRow,
          canReviewRequisitionRow,
          canDecideInventoryRow
        }),
        activeTab
      )
    : [];
  const approveItem = (item: InboxItem) => {
    if (item.kind === "drilling") onDrillingStatus(item.rowId, "approve");
    else if (item.kind === "requisition") onRequisitionStatus(item.rowId, "approve");
    else if (item.kind === "inventory") onInventoryStatus(item.rowId, item.actions.approve?.label === "Issue item" ? "issue" : "approve");
  };
  const rejectItem = (item: InboxItem) => {
    if (item.kind === "drilling") onDrillingStatus(item.rowId, "reject");
    else if (item.kind === "requisition") onRequisitionStatus(item.rowId, "reject");
    else if (item.kind === "inventory") onInventoryStatus(item.rowId, "reject");
  };

  const openReject = (rowId: string) => setOpenRejectionRows((current) => new Set(current).add(rowId));
  // Approve is the one solid black action; Reject is a plain text link (the reason box shows only once Reject is chosen).
  const approveButton = (label: string, disabled: boolean, onClick: () => void) => (
    <button type="button" disabled={disabled} onClick={onClick} className="gf-btn-primary">
      {label}
    </button>
  );
  const rejectLink = (disabled: boolean, onClick: () => void) => (
    <button type="button" disabled={disabled} onClick={onClick} className="text-sm font-medium text-[#d70015] disabled:cursor-not-allowed disabled:opacity-60">
      Reject
    </button>
  );
  const reasonBox = (key: string, value: string, placeholder: string, onChange: (value: string) => void) => (
    <input
      key={key}
      type="text"
      value={value}
      onChange={(event) => onChange(event.target.value)}
      placeholder={placeholder}
      aria-label="Reason for rejecting"
      className="w-52 rounded-lg border border-clear-hairline px-2 py-1 text-xs"
    />
  );
  const stacked = (key: string, ...children: React.ReactNode[]) => (
    <div key={key} className="space-y-1">
      {children.map((child, index) => (
        <div key={index}>{child}</div>
      ))}
    </div>
  );
  const dateCell = (key: string, date: string, by?: string | null) => (
    <div key={key} className="whitespace-nowrap">
      <p className="font-medium text-ink-900">{date}</p>
      {by ? <p className="text-xs text-slate-600">{by}</p> : null}
    </div>
  );

  return (
    <>
      <ClearPageHeader
        title="Approvals"
        sub={loading ? "Loading..." : `${formatNumber(counts.all)} waiting for you · oldest first`}
        viewSwitch={false}
        className="mt-2 lg:mt-0"
      />
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div role="group" aria-label="Choose an approval queue" className="cl-seg max-w-full max-lg:flex-wrap max-lg:rounded-[22px] lg:overflow-x-auto">
            {filters.map((filter) => (
              <button
                key={filter.key}
                type="button"
                onClick={() => {
                  onTabChange(filter.key);
                  if (filter.key === "all") setFullTable(false);
                }}
                aria-pressed={activeTab === filter.key}
                aria-controls="current-approval-queue"
                aria-label={`${filter.label}, ${loading ? "loading" : `${counts[filter.key]} waiting`}`}
                className="whitespace-nowrap max-lg:!min-h-[44px]"
              >
                {filter.label} {loading ? "" : formatNumber(counts[filter.key])}
              </button>
            ))}
          </div>
          <div className="hidden items-center gap-3 lg:flex">
            {activeTab !== "all" && density === "detailed" ? (
              <button type="button" onClick={() => setFullTable((v) => !v)} className="cl-btn text" style={{ height: 30 }}>
                {fullTable ? "Back to the list" : "Full table"}
              </button>
            ) : null}
            <span className="cl-sub">Oldest first</span>
          </div>
        </div>

        <section id="current-approval-queue" aria-labelledby="active-approval-queue-title" className="space-y-3" aria-busy={loading}>
          <h3 id="active-approval-queue-title" className="sr-only">{activeLabel}</h3>
          {!showInbox ? <p className="cl-sub text-sm">{activeTab === "inventory" ? "Oldest first within each request type" : "Oldest first"}</p> : null}
          <WorkflowAssistPanel model={approvalWorkflowAssist} />
        {showInbox ? (
        <>
          <ApprovalsInbox
            items={inboxItems}
            loading={loading}
            actingRowId={actingRowId}
            focusedRowId={focusedRowId}
            notes={{
              drilling: drillingNotes,
              requisition: requisitionNotes,
              inventory: inventoryNotes,
              "inventory-batch": {},
              receipt: {}
            }}
            onNoteChange={(kind, rowId, value) => {
              if (kind === "drilling") onDrillingNoteChange(rowId, value);
              else if (kind === "requisition") onRequisitionNoteChange(rowId, value);
              else if (kind === "inventory") onInventoryNoteChange(rowId, value);
            }}
            onApprove={approveItem}
            onReject={rejectItem}
            onOpenBatch={onOpenInventoryBatchReview}
          />
          {drillingPager && (activeTab === "all" || activeTab === "drilling") ? <ListPager {...drillingPager} noun="drilling reports" /> : null}
          {requisitionPager && (activeTab === "all" || activeTab === "requisitions") ? <ListPager {...requisitionPager} noun="requisitions" /> : null}
        </>
        ) : activeTab === "receipts" ? (
        <div
          id={APPROVAL_SECTION_IDS.receipts}
          className={`overflow-hidden rounded-xl border border-slate-200 ${
            focusedSectionId === APPROVAL_SECTION_IDS.receipts
              ? "ring-2 ring-indigo-100 ring-offset-2 ring-offset-slate-50"
              : ""
          }`}
        >
          <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-3 py-2">
            <div>
              <p className="text-xs text-slate-600">
                Review receipt details before posting.
              </p>
            </div>
            <Link
              href="/purchasing/receipt-follow-up"
              className="text-sm font-medium text-link underline-offset-2 hover:underline"
            >
              Open Purchase Follow-up
            </Link>
          </div>
          {loading ? (
            <p className="px-3 py-3 text-sm text-ink-600">Loading receipt submissions...</p>
          ) : sortedReceiptSubmissionRows.length === 0 ? (
            <p className="px-3 py-3 text-sm text-ink-600">No pending receipt submissions for current filters.</p>
          ) : (
            <div className="max-h-[280px] overflow-auto">
              <DataTable
                compact
                columns={["Submitted", "Supplier / Receipt", "Type and context", "Total", "Review"]}
                rows={sortedReceiptSubmissionRows.map((row) => {
                  const pendingMeta = getPendingAgeMeta(getReceiptSubmissionPendingDate(row));
                  const isHighValue = highValueReceiptThreshold > 0 && row.summary.total >= highValueReceiptThreshold;
                  return [
                    <div key={`submitted-${row.id}`} className="space-y-1 whitespace-nowrap">
                      <p className="font-medium text-ink-900">{formatReceiptSubmissionDate(row.submittedAt, row.reportDate)}</p>
                      {pendingMeta ? <StatusBadge label={pendingMeta.label} tone={pendingMeta.badgeTone} /> : null}
                    </div>,
                    <div key={`supplier-${row.id}`}>
                      <p className="font-medium text-ink-900">{row.summary.supplierName || "-"}</p>
                      <p className="text-xs text-slate-600">
                        Receipt: {row.summary.receiptNumber || "-"}
                        {row.summary.traReceiptNumber ? ` • TRA: ${row.summary.traReceiptNumber}` : ""}
                      </p>
                    </div>,
                    <div key={`type-${row.id}`} className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1">
                        <StatusBadge
                          label={row.classification.tag}
                          tone={
                            row.classification.tag === "MAINTENANCE"
                              ? "amber"
                              : row.classification.tag === "EXPENSE"
                                ? "gray"
                                : "blue"
                          }
                        />
                        <StatusBadge
                          label={
                            row.classification.priority === "HIGH"
                              ? "High priority"
                              : row.classification.priority === "LOW"
                                ? "Low priority"
                                : "Medium priority"
                          }
                          tone={row.classification.priority === "LOW" ? "gray" : "amber"}
                        />
                      </div>
                      <p className="text-xs text-ink-800">
                        <span className="font-medium">{row.classification.contextLabel}</span>
                        {row.classification.tag === "STOCK" ? (
                          <span className="text-slate-600">
                            {" "}• {row.classification.stockUse === "URGENT_USE" ? "Urgent use" : "Warehouse stock"}
                          </span>
                        ) : null}
                      </p>
                    </div>,
                    <div key={`total-${row.id}`} className="flex items-center justify-end gap-1">
                      <span className="font-semibold text-ink-900">
                        {row.summary.currency && row.summary.currency !== "USD"
                          ? `${(row.summary.originalTotal ?? 0).toLocaleString()} ${row.summary.currency}${row.summary.total > 0 ? ` (≈ ${formatCurrency(row.summary.total)})` : " · USD rate pending"}`
                          : formatCurrency(row.summary.total || 0)}
                      </span>
                      {isHighValue ? <StatusBadge label="High value" tone="amber" /> : null}
                    </div>,
                    <Link
                      key={`review-${row.id}`}
                      href={`/purchasing/receipt-follow-up?submissionId=${encodeURIComponent(row.id)}`}
                      className="gf-btn-primary"
                    >
                      Review
                    </Link>
                  ];
                })}
                rowIds={sortedReceiptSubmissionRows.map((row) => `ai-focus-${makeApprovalFocusRowId("receipt", row.id)}`)}
                rowClassNames={sortedReceiptSubmissionRows.map((row) => {
                  const pendingMeta = getPendingAgeMeta(getReceiptSubmissionPendingDate(row));
                  const rowToneClass =
                    row.classification.tag === "MAINTENANCE"
                      ? "bg-amber-50/50"
                      : row.classification.tag === "EXPENSE"
                        ? "bg-slate-50/65"
                        : "";
                  if (focusedRowId === makeApprovalFocusRowId("receipt", row.id)) {
                    return "bg-indigo-50 ring-1 ring-inset ring-indigo-200";
                  }
                  return pendingMeta?.rowClass || rowToneClass;
                })}
              />
            </div>
          )}
        </div>

        ) : activeTab === "requisitions" ? (
        <>
          {loading ? (
            <p className="text-sm text-ink-600">Loading submitted requisitions...</p>
          ) : sortedRequisitionRows.length === 0 ? (
            <p className="text-sm text-ink-600">No submitted requisitions pending approval.</p>
          ) : (
            <div
              id={APPROVAL_SECTION_IDS.requisitions}
              className={`overflow-hidden rounded-xl border border-slate-200 ${
                focusedSectionId === APPROVAL_SECTION_IDS.requisitions
                  ? "ring-2 ring-indigo-100 ring-offset-2 ring-offset-slate-50"
                  : ""
              }`}
            >
              <p className="border-b border-slate-200 px-3 py-2 text-xs text-ink-600">
                Workshop replenishment requires review by a Manager other than the requester.
              </p>
              <div className="max-h-[620px] overflow-auto">
                <DataTable
                  compact
                  columns={["Submitted", "Requisition", "Context and total", "Waiting", "Actions"]}
                  rows={sortedRequisitionRows.map((row) => {
                    const pendingMeta = getPendingAgeMeta(row.submittedAt);
                    const canReview = canReviewRequisitionRow(row);
                    const rejectionRowId = makeApprovalFocusRowId("requisition", row.id);
                    const showRejectionReason = openRejectionRows.has(rejectionRowId);
                    return [
                      dateCell(`${row.id}-submitted`, formatReceiptSubmissionDate(row.submittedAt, row.submittedAt), row.submittedBy.name),
                      <div key={`${row.id}-req`}>
                        <p className="font-medium text-ink-900">{row.requisitionCode}</p>
                        <p className="text-xs text-slate-600">
                          {formatRequisitionType(row.type)} • {formatLiveProjectSpendType(row.liveProjectSpendType)}
                        </p>
                      </div>,
                      <div key={`${row.id}-context`}>
                        <p>{formatRequisitionContext(row.type, row.context, row.contextLabels)}</p>
                        <p className="text-xs font-semibold text-ink-900">{formatMoneyOrHidden(row.totals.estimatedTotalCost, formatCurrency)}</p>
                      </div>,
                      pendingMeta ? <StatusBadge key={`${row.id}-pending`} label={pendingMeta.label} tone={pendingMeta.badgeTone} /> : "-",
                      canReview ? stacked(
                        `${row.id}-actions`,
                        showRejectionReason ? reasonBox(`${row.id}-comment`, requisitionNotes[row.id] || "", "Reason required to reject", (value) => onRequisitionNoteChange(row.id, value)) : null,
                        <div className="flex flex-wrap items-center gap-3">
                          {approveButton("Approve", actingRowId === row.id, () => onRequisitionStatus(row.id, "approve"))}
                          {rejectLink(actingRowId === row.id, () => {
                            if (showRejectionReason) {
                              onRequisitionStatus(row.id, "reject");
                              return;
                            }
                            openReject(rejectionRowId);
                          })}
                        </div>
                      ) : "View only"
                    ];
                  })}
                  rowIds={sortedRequisitionRows.map((row) => `ai-focus-${makeApprovalFocusRowId("requisition", row.id)}`)}
                  rowClassNames={sortedRequisitionRows.map((row) => {
                    const pendingMeta = getPendingAgeMeta(row.submittedAt);
                    if (focusedRowId === makeApprovalFocusRowId("requisition", row.id)) {
                      return "bg-indigo-50 ring-1 ring-inset ring-indigo-200";
                    }
                    return pendingMeta?.rowClass || "";
                  })}
                />
              </div>
            </div>
          )}
          {requisitionPager ? <ListPager {...requisitionPager} noun="requisitions" /> : null}
        </>
        ) : activeTab === "drilling" ? (
        <>
          {loading ? (
            <p className="text-sm text-ink-600">Loading submitted drilling reports...</p>
          ) : sortedDrillingRows.length === 0 ? (
            <p className="text-sm text-ink-600">
              No drilling reports are waiting for review in this view.
            </p>
          ) : (
            <div
              id={APPROVAL_SECTION_IDS.drilling}
              className={`overflow-hidden rounded-xl border border-slate-200 ${
                focusedSectionId === APPROVAL_SECTION_IDS.drilling
                  ? "ring-2 ring-indigo-100 ring-offset-2 ring-offset-slate-50"
                  : ""
              }`}
            >
              <p className="border-b border-slate-200 px-3 py-2 text-xs text-ink-600">
                Approving a report recognizes its revenue and posts any listed consumables to stock and project costs.
              </p>
              {!canManageDrillingApprovals ? (
                <div className="border-b border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                  View only: drilling approval actions are available to ADMIN and MANAGER roles.
                </div>
              ) : null}
              <div className="max-h-[620px] overflow-auto">
                <DataTable
                  compact
                  columns={["Submitted", "Project and rig", "Report", "Waiting", "Actions"]}
                  rows={sortedDrillingRows.map((row) => {
                    const pendingMeta = getPendingAgeMeta(getDrillingPendingDate(row));
                    const rejectionRowId = makeApprovalFocusRowId("drilling", row.id);
                    const showRejectionReason = openRejectionRows.has(rejectionRowId);
                    const consumables = row.pendingConsumables?.map((line) => `${formatNumber(line.quantity)} × ${line.itemName}`).join(", ");
                    const canApprove = canDecideDrillingRow(row, "approve");
                    const canReject = canDecideDrillingRow(row, "reject");
                    return [
                      dateCell(`${row.id}-submitted`, formatApprovalDate(row.date) ?? "-", row.submittedBy?.fullName),
                      <div key={`${row.id}-project`}>
                        <p className="font-medium text-ink-900">{row.project.name}</p>
                        <p className="text-xs text-slate-600">
                          {row.client.name} • {row.rig.rigCode}
                        </p>
                      </div>,
                      <div key={`${row.id}-report`}>
                        <p>
                          Hole {row.holeNumber} • <span className="font-semibold">{formatNumber(row.totalMetersDrilled)} m</span> • {row.workHours.toFixed(1)} h
                          {" "}• Setup hours {formatNumber(Number(row.setupHours ?? 0))}
                        </p>
                        {formatBillingReview(row) ? <p className="text-xs text-amber-800">{formatBillingReview(row)}</p> : null}
                        {consumables ? <p className="text-xs text-slate-600">Consumables: {consumables}</p> : null}
                      </div>,
                      pendingMeta ? <StatusBadge key={`${row.id}-pending`} label={pendingMeta.label} tone={pendingMeta.badgeTone} /> : "-",
                      canApprove || canReject ? stacked(
                        `${row.id}-actions`,
                        showRejectionReason ? reasonBox(`${row.id}-comment`, drillingNotes[row.id] || "", "Rejection reason (required, min 3 characters)", (value) => onDrillingNoteChange(row.id, value)) : null,
                        <div className="flex flex-wrap items-center gap-3">
                          {canApprove ? approveButton("Approve", actingRowId === row.id, () => onDrillingStatus(row.id, "approve")) : null}
                          {canReject
                            ? rejectLink(actingRowId === row.id, () => {
                                if (showRejectionReason) {
                                  onDrillingStatus(row.id, "reject");
                                  return;
                                }
                                openReject(rejectionRowId);
                              })
                            : null}
                        </div>
                      ) : "View only"
                    ];
                  })}
                  rowIds={sortedDrillingRows.map((row) => `ai-focus-${makeApprovalFocusRowId("drilling", row.id)}`)}
                  rowClassNames={sortedDrillingRows.map((row) => {
                    const pendingMeta = getPendingAgeMeta(getDrillingPendingDate(row));
                    if (focusedRowId === makeApprovalFocusRowId("drilling", row.id)) {
                      return "bg-indigo-50 ring-1 ring-inset ring-indigo-200";
                    }
                    return pendingMeta?.rowClass || "";
                  })}
                />
              </div>
            </div>
          )}
          {drillingPager ? <ListPager {...drillingPager} noun="drilling reports" /> : null}
        </>
        ) : loading ? (
          <p className="text-sm text-ink-600">Loading inventory usage requests...</p>
        ) : sortedInventoryRows.length === 0 && sortedInventoryBatchRows.length === 0 ? (
          <p className="text-sm text-ink-600">No pending inventory usage requests for current filters.</p>
        ) : (
          <div
            id={APPROVAL_SECTION_IDS.inventory}
            className={`overflow-hidden rounded-xl border border-slate-200 ${
              focusedSectionId === APPROVAL_SECTION_IDS.inventory
                ? "ring-2 ring-indigo-100 ring-offset-2 ring-offset-slate-50"
                : ""
            }`}
          >
            {!canManageInventoryApprovals ? (
              <div className="border-b border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800">
                View only: Office reviews inventory usage requests and issues stock.
              </div>
            ) : null}
            <div className="max-h-[620px] overflow-auto space-y-3 p-3">
              <div className="rounded-lg border border-slate-200 bg-white">
                <div className="border-b border-slate-200 bg-slate-50 px-3 py-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                    Single-item usage requests
                  </h4>
                </div>
                {sortedInventoryRows.length === 0 ? (
                  <p className="px-3 py-3 text-sm text-ink-600">
                    No pending single-item usage requests for current filters.
                  </p>
                ) : (
                  <DataTable
                    compact
                    columns={["Submitted", "Item", "For", "Waiting", "Actions"]}
                    rows={sortedInventoryRows.map((row) => {
                      const pendingMeta = getPendingAgeMeta(getInventoryPendingDate(row));
                      const issue = row.status === "READY_TO_ISSUE";
                      const canApprove = canDecideInventoryRow(row, issue ? "issue" : "approve");
                      const canReject = canDecideInventoryRow(row, "reject");
                      const rejectionRowId = makeApprovalFocusRowId("inventory", row.id);
                      const showRejectionReason = openRejectionRows.has(rejectionRowId);
                      return [
                        dateCell(
                          `${row.id}-submitted`,
                          formatApprovalDate(row.createdAt) ?? "-",
                          [row.requestedBy?.fullName, row.requestedForDate ? `for ${formatApprovalDate(row.requestedForDate)}` : null].filter(Boolean).join(" • ")
                        ),
                        <span key={`${row.id}-item`} className="font-medium text-ink-900">
                          {formatNumber(row.quantity)} × {row.item.name}
                        </span>,
                        <div key={`${row.id}-for`}>
                          <p>{[row.project?.name, row.rig?.rigCode || row.location?.name, row.maintenanceRequest?.requestCode].filter(Boolean).join(" • ") || "-"}</p>
                          <p className="max-w-[300px] text-xs text-slate-600">{row.reason}</p>
                        </div>,
                        <div key={`${row.id}-status`} className="flex flex-wrap items-center gap-1">
                          {pendingMeta ? <StatusBadge label={pendingMeta.label} tone={pendingMeta.badgeTone} /> : null}
                          <StatusBadge
                            label={issue ? "Ready to issue" : row.status === "PENDING" ? "Pending" : "Submitted"}
                            tone={issue ? "green" : row.status === "PENDING" ? "amber" : "blue"}
                          />
                          {inventoryRowWarnings[row.id] ? <StatusBadge label={inventoryRowWarnings[row.id]} tone="red" /> : null}
                        </div>,
                        canApprove || canReject ? stacked(
                          `${row.id}-actions`,
                          showRejectionReason ? reasonBox(`${row.id}-comment`, inventoryNotes[row.id] || "", "Reason (optional)", (value) => onInventoryNoteChange(row.id, value)) : null,
                          <div className="flex flex-wrap items-center gap-3">
                            {canApprove ? approveButton(issue ? "Issue item" : "Approve", actingRowId === row.id, () => onInventoryStatus(row.id, issue ? "issue" : "approve")) : null}
                            {canReject
                              ? rejectLink(actingRowId === row.id, () => {
                                  if (showRejectionReason) {
                                    onInventoryStatus(row.id, "reject");
                                    return;
                                  }
                                  openReject(rejectionRowId);
                                })
                              : null}
                          </div>
                        ) : "View only"
                      ];
                    })}
                    rowIds={sortedInventoryRows.map((row) => `ai-focus-${makeApprovalFocusRowId("inventory", row.id)}`)}
                    rowClassNames={sortedInventoryRows.map((row) => {
                      const pendingMeta = getPendingAgeMeta(getInventoryPendingDate(row));
                      if (focusedRowId === makeApprovalFocusRowId("inventory", row.id)) {
                        return "bg-indigo-50 ring-1 ring-inset ring-indigo-200";
                      }
                      if (inventoryRowWarnings[row.id]) {
                        return "bg-amber-50/55";
                      }
                      return pendingMeta?.rowClass || "";
                    })}
                  />
                )}
              </div>

              <div className="rounded-lg border border-slate-200 bg-white">
                <div className="border-b border-slate-200 bg-slate-50 px-3 py-2">
                  <h4 className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                    Batch usage requests
                  </h4>
                </div>
                {sortedInventoryBatchRows.length === 0 ? (
                  <p className="px-3 py-3 text-sm text-ink-600">
                    No pending batch usage requests for current filters.
                  </p>
                ) : (
                  <DataTable
                    compact
                    columns={["Submitted", "Batch", "For", "Waiting", "Review"]}
                    rows={sortedInventoryBatchRows.map((row) => {
                      const pendingMeta = getPendingAgeMeta(getInventoryBatchPendingDate(row));
                      return [
                        dateCell(`${row.id}-submitted`, formatApprovalDate(row.createdAt) ?? "-", row.requestedBy?.fullName),
                        <div key={`${row.id}-batch`}>
                          <p className="font-medium text-ink-900">{row.batchCode}</p>
                          <p className="text-xs text-slate-600">
                            {formatNumber(row.summary.lineCount)} lines • Qty {formatNumber(row.summary.totalQuantity)}
                          </p>
                        </div>,
                        [row.project?.name, row.rig?.rigCode || row.location?.name].filter(Boolean).join(" • ") || "-",
                        <div key={`${row.id}-status`} className="flex flex-wrap items-center gap-1">
                          {pendingMeta ? <StatusBadge label={pendingMeta.label} tone={pendingMeta.badgeTone} /> : null}
                          <StatusBadge label={row.status === "PENDING" ? "Pending" : "Submitted"} tone={row.status === "PENDING" ? "amber" : "blue"} />
                        </div>,
                        canDecideInventoryRow(row, "approve") || canDecideInventoryRow(row, "reject") ? (
                        <button
                          key={`${row.id}-review`}
                          type="button"
                          disabled={actingRowId === row.id}
                          onClick={() => onOpenInventoryBatchReview(row.id)}
                          className="gf-btn-primary"
                        >
                          Review batch
                        </button>
                        ) : "View only"
                      ];
                    })}
                    rowIds={sortedInventoryBatchRows.map(
                      (row) => `ai-focus-${makeApprovalFocusRowId("inventory", row.id)}`
                    )}
                    rowClassNames={sortedInventoryBatchRows.map((row) => {
                      const pendingMeta = getPendingAgeMeta(getInventoryBatchPendingDate(row));
                      if (focusedRowId === makeApprovalFocusRowId("inventory", row.id)) {
                        return "bg-indigo-50 ring-1 ring-inset ring-indigo-200";
                      }
                      return pendingMeta?.rowClass || "";
                    })}
                  />
                )}
              </div>
            </div>
          </div>
        )}
        </section>
      </div>
    </>
  );
}
