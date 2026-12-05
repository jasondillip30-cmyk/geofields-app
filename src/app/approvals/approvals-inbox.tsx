"use client";

import Link from "next/link";
import { useState } from "react";

import { StatusBadge } from "./approvals-page-utils";
import type { InboxItem, InboxKind } from "./approvals-inbox-items";

export interface ApprovalsInboxProps {
  items: InboxItem[];
  loading: boolean;
  actingRowId: string | null;
  focusedRowId: string | null;
  notes: Record<InboxKind, Record<string, string>>;
  onNoteChange: (kind: InboxKind, rowId: string, value: string) => void;
  onApprove: (item: InboxItem) => void;
  onReject: (item: InboxItem) => void;
  onOpenBatch: (rowId: string) => void;
}

/**
 * The one approvals inbox (Redesign A section 4): every queue in one oldest-first list. Approve is the one solid black action. Reject is a plain text link;
 * the reason box appears only after choosing Reject. Which buttons a viewer gets comes from the page's own permission predicates (see approvals-inbox-items.ts).
 */
export function ApprovalsInbox({ items, loading, actingRowId, focusedRowId, notes, onNoteChange, onApprove, onReject, onOpenBatch }: ApprovalsInboxProps) {
  const [rejecting, setRejecting] = useState<Set<string>>(() => new Set());

  if (loading) return <p className="text-sm text-clear-muted">Loading approvals...</p>;
  if (items.length === 0) return <p className="rounded-card bg-white p-5 text-sm text-clear-muted shadow-card">Nothing is waiting for approval.</p>;

  return (
    <ul className="space-y-3" data-testid="approvals-inbox">
      {items.map((item) => {
        const busy = actingRowId === item.rowId;
        const isRejecting = rejecting.has(item.key);
        const focused = focusedRowId === item.focusId.replace(/^ai-focus-/, "");
        return (
          <li
            key={item.key}
            id={item.focusId}
            data-testid="approvals-inbox-item"
            className={`rounded-card bg-white p-4 shadow-card ${focused ? "ring-2 ring-link" : ""}`}
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-xs font-medium uppercase tracking-wide text-clear-muted">{item.kindLabel}</p>
                <p className="text-base font-semibold text-clear-text">{item.title}</p>
                {item.detail ? <p className="text-sm text-clear-muted">{item.detail}</p> : null}
                <p className="mt-1 text-xs text-clear-muted">
                  {item.date}
                  {item.by ? ` • ${item.by}` : ""}
                </p>
              </div>
              {item.age ? <StatusBadge label={item.age.label} tone={item.age.badgeTone} /> : null}
            </div>

            {isRejecting ? (
              <div className="mt-3 space-y-2">
                <label className="block text-sm text-clear-text">
                  <span className="sr-only">Reason for rejecting</span>
                  <input
                    type="text"
                    value={notes[item.kind]?.[item.rowId] || ""}
                    onChange={(event) => onNoteChange(item.kind, item.rowId, event.target.value)}
                    placeholder={item.kind === "inventory" ? "Reason (optional)" : "Reason required to reject"}
                    className="w-full rounded-lg border border-clear-hairline px-3 py-2 text-sm"
                  />
                </label>
                <div className="flex items-center gap-4">
                  <button type="button" disabled={busy} onClick={() => onReject(item)} className="text-sm font-semibold text-[#d70015] disabled:opacity-60">
                    Confirm reject
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setRejecting((current) => {
                        const next = new Set(current);
                        next.delete(item.key);
                        return next;
                      })
                    }
                    className="text-sm text-clear-muted"
                  >
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-3 flex flex-wrap items-center gap-4">
                {item.actions.approve ? (
                  <button type="button" disabled={busy} onClick={() => onApprove(item)} className="gf-btn-primary">
                    {item.actions.approve.label}
                  </button>
                ) : null}
                {item.actions.review === "batch" ? (
                  <button type="button" disabled={busy} onClick={() => onOpenBatch(item.rowId)} className="gf-btn-primary">
                    Review batch
                  </button>
                ) : null}
                {item.actions.review === "receipt" && item.receiptHref ? (
                  <Link href={item.receiptHref} className="gf-btn-primary">
                    Review
                  </Link>
                ) : null}
                {item.actions.reject ? (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setRejecting((current) => new Set(current).add(item.key))}
                    className="text-sm font-medium text-[#d70015] disabled:opacity-60"
                  >
                    Reject
                  </button>
                ) : null}
                {!item.actions.approve && !item.actions.reject && !item.actions.review ? <span className="text-sm text-clear-muted">View only</span> : null}
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
