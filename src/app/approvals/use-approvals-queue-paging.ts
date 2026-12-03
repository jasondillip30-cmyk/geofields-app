"use client";

import { useCallback } from "react";

import { usePagedList } from "@/components/ui/use-paged-list";
import { applyListPaging, readListCounts, readListPaging, type ListPagingOptions } from "@/lib/paged-list-client";
import { REQUISITION_APPROVAL_QUEUE_STATUS } from "@/lib/requisition-lifecycle";

import { readApiError } from "./approvals-page-utils";
import type { DrillingApprovalRow, RequisitionApprovalRow } from "./approvals-page-types";

const DRILL_ERROR = "Failed to load submitted drilling reports.";
const REQ_ERROR = "Failed to load submitted purchase requisitions.";

export function useApprovalsQueuePaging(filters: {
  from: string;
  to: string;
  clientId: string;
  rigId: string;
}) {
  const filterKey = [filters.from, filters.to, filters.clientId, filters.rigId].join("|");

  const loadDrilling = useCallback(async (options: ListPagingOptions) => {
    const search = applyListPaging(new URLSearchParams(), options);
    if (filters.from) search.set("from", filters.from);
    if (filters.to) search.set("to", filters.to);
    if (filters.clientId !== "all") search.set("clientId", filters.clientId);
    if (filters.rigId !== "all") search.set("rigId", filters.rigId);
    // Pending rows are never hidden by the 90-day window; order=asc matches the oldest-first queue.
    search.set("approvalStatus", "SUBMITTED");
    search.set("order", "asc");
    const response = await fetch(`/api/drilling-reports?${search.toString()}`, { cache: "no-store" });
    const payload = response.ok ? await response.json() : { data: [] };
    return { rows: (payload.data || []) as DrillingApprovalRow[], paging: readListPaging(payload), counts: readListCounts(payload) };
  }, [filters.clientId, filters.from, filters.rigId, filters.to]);

  const loadRequisitions = useCallback(async (options: ListPagingOptions) => {
    const search = applyListPaging(new URLSearchParams(), options);
    search.set("status", REQUISITION_APPROVAL_QUEUE_STATUS);
    search.set("order", "asc");
    const response = await fetch(`/api/requisitions?${search.toString()}`, { cache: "no-store" });
    if (!response.ok) {
      throw new Error(await readApiError(response, REQ_ERROR));
    }
    const payload = await response.json();
    return { rows: (payload.data || []) as RequisitionApprovalRow[], paging: readListPaging(payload), counts: readListCounts(payload) };
  }, []);

  return {
    drilling: usePagedList<DrillingApprovalRow>(loadDrilling, DRILL_ERROR, filterKey),
    requisitions: usePagedList<RequisitionApprovalRow>(loadRequisitions, REQ_ERROR)
  };
}
