"use client";

import { useState } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { useRole } from "@/components/layout/role-provider";
import { isHiddenMoney } from "@/lib/cost-visibility";
import { canReviewRequisition } from "@/lib/auth/approval-policy";
import { canRaiseOrPostServiceRequisition, serviceTypeLabel } from "@/lib/service-requisition";
import { ServiceInvoiceForm } from "./service-invoice-form";
import { readServiceApiError, type ServiceRequestRow } from "./service-types";

const STATUS_LABEL: Record<ServiceRequestRow["status"], { text: string; tone: "blue" | "green" | "amber" | "red" | "slate" }> = {
  SUBMITTED: { text: "Submitted", tone: "amber" },
  APPROVED: { text: "Approved, awaiting invoice", tone: "blue" },
  REJECTED: { text: "Rejected", tone: "red" },
  PURCHASE_COMPLETED: { text: "Posted", tone: "green" }
};

function estimateText(row: ServiceRequestRow) {
  const service = row.service;
  if (isHiddenMoney(service?.estimatedAmount)) return "Hidden";
  return service?.estimatedAmount
    ? `${service.estimateCurrency} ${service.estimatedAmount.toLocaleString("en-US")}`
    : "No estimate";
}

export function ServiceRequestList({
  rows,
  onChanged
}: {
  rows: ServiceRequestRow[];
  onChanged: (message?: string) => void;
}) {
  const { role, user } = useRole();
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [postingId, setPostingId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function decide(row: ServiceRequestRow, action: "approve" | "reject") {
    setBusyId(row.id);
    setError(null);
    try {
      const response = await fetch(`/api/requisitions/${row.id}/status`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action, ...(action === "reject" ? { reason } : {}) })
      });
      if (!response.ok) {
        setError(await readServiceApiError(response, "The decision could not be saved."));
        return;
      }
      setRejectingId(null);
      setReason("");
      onChanged(action === "approve" ? "Approved. This is still not a cost until the invoice is posted." : "Rejected.");
    } catch {
      setError("The decision could not be saved. Try again.");
    } finally {
      setBusyId(null);
    }
  }

  if (rows.length === 0) {
    return <p className="text-sm text-ink-600">No service requests yet.</p>;
  }

  return (
    <div className="space-y-3">
      {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p>}
      {rows.map((row) => {
        const awaitingFinalize = row.status === "APPROVED" && Boolean(row.purchase.receiptSubmissionId) && !row.purchase.postedAt;
        const status = awaitingFinalize
          ? { text: "Invoice sent, awaiting Manager finalize", tone: "amber" as const }
          : STATUS_LABEL[row.status];
        const canReview = row.status === "SUBMITTED" && canReviewRequisition(role, user?.id, row);
        const canPost = row.status === "APPROVED" && !awaitingFinalize && canRaiseOrPostServiceRequisition(role);
        return (
          <article key={row.id} className="space-y-2 rounded-xl border border-slate-200 bg-white p-3" data-testid="service-request-row">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-base font-semibold text-ink-900">
                {row.service ? serviceTypeLabel(row.service.serviceType) : "Service"}: {row.contextLabels.projectName || "Project"}
              </h3>
              <Badge tone={status.tone}>{status.text}</Badge>
            </div>
            <p className="text-sm text-ink-700">
              {row.contextLabels.rigCode ? `Rig ${row.contextLabels.rigCode} · ` : ""}
              {row.requestedVendorName || "Supplier not set"} · {row.service?.serviceDate} · Estimate: {estimateText(row)}
            </p>
            <p className="text-xs text-slate-500">{row.requisitionCode} · raised by {row.submittedBy.name}</p>
            {row.status === "REJECTED" && row.approval.rejectionReason && (
              <p className="text-sm text-rose-800">Reason: {row.approval.rejectionReason}</p>
            )}
            {row.status === "PURCHASE_COMPLETED" && (
              <p className="text-sm font-medium text-emerald-800">
                Cost posted: {isHiddenMoney(row.totals.actualPostedCost) ? "Hidden" : `USD ${row.totals.actualPostedCost.toLocaleString("en-US")}`}
              </p>
            )}
            {row.status !== "PURCHASE_COMPLETED" && row.status !== "REJECTED" && (
              <p className="text-xs text-amber-800">Not a cost until the invoice is posted.</p>
            )}
            {row.status === "SUBMITTED" && !canReview && (
              <p className="text-xs text-slate-500">Waiting for a Manager or Admin (not the person who raised it).</p>
            )}
            {canReview && rejectingId !== row.id && (
              <div className="flex gap-2">
                <Button type="button" size="sm" disabled={busyId === row.id} onClick={() => void decide(row, "approve")}>Approve</Button>
                <Button type="button" size="sm" variant="outline" onClick={() => setRejectingId(row.id)}>Reject</Button>
              </div>
            )}
            {canReview && rejectingId === row.id && (
              <div className="space-y-2">
                <input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="Reason (at least 3 characters)" className="w-full rounded-lg border border-slate-200 px-3 py-2 text-base" />
                <div className="flex gap-2">
                  <Button type="button" size="sm" variant="destructive" disabled={reason.trim().length < 3 || busyId === row.id} onClick={() => void decide(row, "reject")}>Confirm reject</Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setRejectingId(null)}>Cancel</Button>
                </div>
              </div>
            )}
            {canPost && postingId !== row.id && (
              <Button type="button" size="sm" onClick={() => setPostingId(row.id)}>Post invoice</Button>
            )}
            {canPost && postingId === row.id && (
              <ServiceInvoiceForm
                row={row}
                onCancel={() => setPostingId(null)}
                onDone={(message) => { setPostingId(null); onChanged(message); }}
              />
            )}
          </article>
        );
      })}
    </div>
  );
}
