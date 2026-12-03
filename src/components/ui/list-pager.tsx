"use client";

import React from "react";

import type { ListPagingMeta } from "@/lib/paged-list-client";

export interface ListPagerProps {
  paging: ListPagingMeta | null;
  loading: boolean;
  widened: boolean;
  onLoadMore: () => void;
  onShowOlder: () => void;
  noun: string;
}

export function ListPager({ paging, loading, widened, onLoadMore, onShowOlder, noun }: ListPagerProps) {
  if (!paging) return null;

  const showOlder = !paging.hasMore && !widened && Boolean(paging.windowDays);
  const status = showOlder ? "Showing the last 90 days." : widened && !paging.hasMore ? "Showing all records." : "";
  if (!paging.hasMore && !status) return null;

  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
      <p aria-live="polite" className={status ? "text-sm text-slate-600" : "sr-only"}>{status}</p>
      {paging.hasMore && (
        <button
          type="button"
          className="gf-btn-secondary min-h-11"
          disabled={loading}
          aria-label={loading ? undefined : `Load more ${noun}`}
          onClick={onLoadMore}
        >
          {loading ? "Loading…" : "Load more"}
        </button>
      )}
      {showOlder && (
        <button type="button" className="gf-btn-secondary min-h-11" disabled={loading} onClick={onShowOlder}>
          {loading ? "Loading…" : "Show older than 90 days"}
        </button>
      )}
    </div>
  );
}
