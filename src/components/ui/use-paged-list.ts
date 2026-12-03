"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { mergeRowsById, type ListPagingMeta, type ListPagingOptions } from "@/lib/paged-list-client";

type ListPage<Row, Stats, Counts = Record<string, unknown>> = { rows: Row[]; paging: ListPagingMeta | null; stats?: Stats; counts?: Counts };
type PageLoader<Row, Stats, Counts = Record<string, unknown>> = (options: ListPagingOptions) => Promise<ListPage<Row, Stats, Counts>>;
type ListScope<Row, Stats, Counts = Record<string, unknown>> = {
  loadPage: PageLoader<Row, Stats, Counts>;
  requestId: number;
  busy: boolean;
  widened: boolean;
  pageCount: number;
};

export function usePagedList<Row extends { id: string }, Stats = never, Counts = Record<string, unknown>>(
  loadPage: PageLoader<Row, Stats, Counts>,
  fallbackError: string,
  resetKey = ""
) {
  const [page, setPage] = useState<ListPage<Row, Stats, Counts>>({ rows: [], paging: null });
  const [loading, setLoading] = useState(true);
  const [pagerLoading, setPagerLoading] = useState(false);
  const [widened, setWidened] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeScope = useRef<ListScope<Row, Stats, Counts> | null>(null);

  const requestPage = useCallback(async (
    scope: ListScope<Row, Stats, Counts>,
    action: "replace" | "append" | "widen",
    cursor?: string
  ) => {
    const requestId = ++scope.requestId;
    const isCurrent = () => activeScope.current === scope && scope.requestId === requestId;
    const widen = action === "widen" || scope.widened;
    scope.busy = true;
    setLoading(action === "replace");
    setPagerLoading(true);
    setError(null);

    try {
      let incoming = await scope.loadPage({ cursor, widen });
      if (!isCurrent()) return;

      let pagesRead = 1;
      // Refresh loaded pages after a mutation so results and selected rows stay current.
      while (action === "replace" && pagesRead < scope.pageCount && incoming.paging?.nextCursor) {
        const next = await scope.loadPage({ cursor: incoming.paging.nextCursor, widen });
        if (!isCurrent()) return;
        incoming = { ...next, rows: mergeRowsById(incoming.rows, next.rows), stats: next.stats ?? incoming.stats };
        pagesRead += 1;
      }

      setPage((current) => ({
        rows: mergeRowsById(action === "append" ? current.rows : [], incoming.rows),
        paging: incoming.paging,
        stats: action === "append" ? incoming.stats ?? current.stats : incoming.stats,
        counts: action === "append" ? incoming.counts ?? current.counts : incoming.counts
      }));
      scope.pageCount = action === "append" ? scope.pageCount + 1 : pagesRead;
      scope.widened = widen;
      setWidened(widen);
    } catch (loadError) {
      if (!isCurrent()) return;
      if (action === "replace") setPage({ rows: [], paging: null, counts: undefined });
      setError(loadError instanceof Error ? loadError.message : fallbackError);
    } finally {
      if (isCurrent()) {
        scope.busy = false;
        setLoading(false);
        setPagerLoading(false);
      }
    }
  }, [fallbackError]);

  useEffect(() => {
    const scope = { loadPage, requestId: 0, busy: false, widened: false, pageCount: 1 };
    activeScope.current = scope;
    setWidened(false);
    void requestPage(scope, "replace");
    return () => { activeScope.current = null; };
  }, [loadPage, requestPage, resetKey]);

  const refresh = useCallback(async () => {
    const scope = activeScope.current;
    if (scope) await requestPage(scope, "replace");
  }, [requestPage]);

  const paging = loading ? null : page.paging;
  return {
    rows: page.rows,
    stats: page.stats,
    counts: page.counts,
    loading,
    error,
    refresh,
    pager: {
      paging,
      loading: pagerLoading,
      widened,
      onLoadMore: () => {
        const scope = activeScope.current;
        if (scope && !scope.busy && paging?.hasMore && paging.nextCursor) {
          void requestPage(scope, "append", paging.nextCursor);
        }
      },
      onShowOlder: () => {
        const scope = activeScope.current;
        if (scope && !scope.busy && !scope.widened && paging?.windowDays && !paging.hasMore) {
          void requestPage(scope, "widen");
        }
      }
    }
  };
}
