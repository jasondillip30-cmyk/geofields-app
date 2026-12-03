"use client";

import { useCallback } from "react";

import { usePagedList } from "@/components/ui/use-paged-list";
import { applyListPaging, readListCounts, readListPaging, type ListPagingOptions } from "@/lib/paged-list-client";
import { buildRequisitionHistorySearchParams } from "./requisition-workflow-state-utils";
import type { RequisitionRow } from "./requisition-workflow-types";

const LOAD_ERROR = "Failed to load requisitions.";

export function useRequisitionHistoryPaging(filters: Parameters<typeof buildRequisitionHistorySearchParams>[0]) {
  const search = buildRequisitionHistorySearchParams(filters).toString();
  const loadPage = useCallback(async (options: ListPagingOptions) => {
    const query = applyListPaging(new URLSearchParams(search), options);
    query.set("excludeType", "PROJECT_SERVICE");
    const response = await fetch(`/api/requisitions?${query.toString()}`, { cache: "no-store" });
    const payload = (await response.json().catch(() => null)) as
      | { data?: RequisitionRow[]; message?: string }
      | null;
    if (!response.ok) throw new Error(payload?.message || LOAD_ERROR);

    return {
      // Service requests (truck/crane hire, pump-to-rig fuel) live on the Services page.
      rows: Array.isArray(payload?.data) ? payload.data : [],
      paging: readListPaging(payload),
      counts: readListCounts(payload)
    };
  }, [search]);

  return usePagedList(loadPage, LOAD_ERROR);
}
