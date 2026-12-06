"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";

import { useIsLaptop } from "@/components/clear/use-is-laptop";

import { waitingLabel, type InboxItem, type InboxKind } from "./approvals-inbox-items";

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

const toneClass = (tone: InboxItem["tone"]) => (tone === "grey" ? "" : tone);
const ageClass = (item: InboxItem) => item.age?.badgeTone ?? "";

/**
 * The approvals inbox as the approved mockups draw it (round1 after/approvals-phone.png, approvals-desktop.png).
 * Phone: the oldest item is a large card (type and age pills, the project, Hole / Metres / Hours tiles, "By ...", a large blue Approve and a red
 * "Reject…"); the rest are compact cards with a light Approve (tap a card to open it large). Laptop: one card of table rows (type, what, date,
 * value, by, age, actions). Reject… opens the reason box; it stays hidden until then. Which buttons a viewer gets comes from the page's own
 * permission predicates, the same ones the server enforces (approvals-inbox-items.ts).
 */
export function ApprovalsInbox({ items, loading, actingRowId, focusedRowId, notes, onNoteChange, onApprove, onReject, onOpenBatch }: ApprovalsInboxProps) {
  const laptop = useIsLaptop();
  const [rejecting, setRejecting] = useState<Set<string>>(() => new Set());
  const [expanded, setExpanded] = useState<string | null>(null);

  if (loading) return <p className="cl-sub">Loading approvals...</p>;
  if (items.length === 0) return <p className="cl-card p-4 md:p-6 text-[15px] text-clear-muted">Nothing is waiting for approval.</p>;

  const startReject = (item: InboxItem) => setRejecting((current) => new Set(current).add(item.key));
  const stopReject = (item: InboxItem) =>
    setRejecting((current) => {
      const next = new Set(current);
      next.delete(item.key);
      return next;
    });

  const rejectBox = (item: InboxItem, busy: boolean) => (
    <div className="mt-3 space-y-2">
      <label className="block text-sm text-clear-text">
        <span className="sr-only">Reason for rejecting</span>
        <input
          type="text"
          value={notes[item.kind]?.[item.rowId] || ""}
          onChange={(event) => onNoteChange(item.kind, item.rowId, event.target.value)}
          placeholder={item.kind === "inventory" ? "Reason (optional)" : "Reason required to reject"}
          className="w-full rounded-xl border border-clear-hairline px-3 py-2 text-sm"
          autoFocus
        />
      </label>
      <div className="flex items-center gap-2">
        <button type="button" disabled={busy} onClick={() => onReject(item)} className="cl-btn text red">
          Confirm reject
        </button>
        <button type="button" onClick={() => stopReject(item)} className="cl-btn text" style={{ color: "var(--gf-text-muted)" }}>
          Cancel
        </button>
      </div>
    </div>
  );

  // The main action of an item: Approve / Issue item, or Review for a batch or a receipt. `size` follows the mockup: lg on the large card,
  // the plain blue button on the first laptop row, light everywhere else.
  const mainAction = (item: InboxItem, busy: boolean, size: "lg" | "plain" | "light"): ReactNode => {
    const cls = size === "lg" ? "cl-btn lg" : size === "light" ? "cl-btn light" : "cl-btn";
    const style = size === "plain" ? { padding: "0 28px" } : undefined;
    if (item.actions.approve)
      return (
        <button type="button" disabled={busy} onClick={() => onApprove(item)} className={cls} style={style}>
          {item.actions.approve.label}
        </button>
      );
    if (item.actions.review === "batch")
      return (
        <button type="button" disabled={busy} onClick={() => onOpenBatch(item.rowId)} className={cls} style={style}>
          Review batch
        </button>
      );
    if (item.actions.review === "receipt" && item.receiptHref)
      return (
        <Link href={item.receiptHref} className={cls} style={style}>
          Review
        </Link>
      );
    if (!item.actions.reject) return <span className="cl-sub text-sm">View only</span>;
    return null;
  };

  if (laptop) {
    return (
      <div className="cl-card px-[26px] py-1.5" data-testid="approvals-table">
        <ul data-testid="approvals-inbox">
          {items.map((item, index) => {
            const busy = actingRowId === item.rowId;
            const isRejecting = rejecting.has(item.key);
            const focused = focusedRowId === item.focusId.replace(/^ai-focus-/, "");
            const age = waitingLabel(item.sortAt);
            return (
              <li
                key={item.key}
                id={item.focusId}
                data-testid="approvals-inbox-item"
                className={`group py-[18px] ${index ? "border-t border-[#ededf0]" : ""} ${focused ? "rounded-xl ring-2 ring-link" : ""}`}
              >
                <div className="flex items-center gap-5">
                  <div className="w-[128px] shrink-0">
                    <span className={`cl-pill ${toneClass(item.tone)}`}>{item.typeLabel}</span>
                  </div>
                  <div className="min-w-[230px] flex-1">
                    <div className="whitespace-nowrap text-lg font-semibold">{item.heading}</div>
                    <div className="cl-sub" style={{ fontSize: 14 }}>
                      {item.tableSub}
                    </div>
                  </div>
                  <div className="cl-sub cl-num w-[100px] shrink-0">{item.date}</div>
                  <div className="cl-num w-[100px] shrink-0 font-semibold">{item.value}</div>
                  <div className="cl-sub w-[100px] shrink-0">{item.by}</div>
                  <div className="w-[80px] shrink-0">{age ? <span className={`cl-pill ${ageClass(item)}`}>{age}</span> : null}</div>
                  <div className="flex w-[200px] shrink-0 items-center justify-end gap-1">
                    {item.actions.reject && !isRejecting ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => startReject(item)}
                        className={`cl-btn text red ${index === 0 ? "" : "opacity-0 focus:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100"}`}
                      >
                        Reject…
                      </button>
                    ) : null}
                    {mainAction(item, busy, index === 0 ? "plain" : "light")}
                  </div>
                </div>
                {item.tiles?.some((tile) => tile.label === "Setup hours" || tile.label === "Billing") ? (
                  <div className="ml-[148px] mt-1 flex flex-wrap items-baseline gap-x-4 gap-y-0.5 text-sm text-slate-600">
                    {item.tiles
                      .filter((tile) => tile.label === "Setup hours" || tile.label === "Billing")
                      .map((tile) => (
                        <span key={tile.label} className={tile.label === "Billing" ? "text-amber-800" : undefined}>
                          {tile.label === "Setup hours" ? `Setup hours ${tile.value}` : tile.value}
                        </span>
                      ))}
                  </div>
                ) : null}
                {isRejecting ? <div className="ml-[148px] max-w-xl">{rejectBox(item, busy)}</div> : null}
              </li>
            );
          })}
        </ul>
      </div>
    );
  }

  return (
    <ul data-testid="approvals-inbox">
      {items.map((item, index) => {
        const busy = actingRowId === item.rowId;
        const isRejecting = rejecting.has(item.key);
        const focused = focusedRowId === item.focusId.replace(/^ai-focus-/, "");
        const age = waitingLabel(item.sortAt);
        const large = index === 0 || expanded === item.key || isRejecting || focused;
        if (!large) {
          return (
            <li key={item.key} id={item.focusId} data-testid="approvals-inbox-item" className="cl-card mt-4 flex items-center gap-3 p-4">
              <button type="button" onClick={() => setExpanded(item.key)} className="min-h-0 min-w-0 flex-1 rounded-none text-left" aria-label={`Open ${item.typeLabel}: ${item.heading}`}>
                <span className={`cl-pill mb-1.5 ${item.tone === "grey" ? "" : "amber"}`}>
                  {item.typeLabel}
                  {age ? ` · ${age}` : ""}
                </span>
                <span className="block text-[17px] font-semibold">{item.heading}</span>
                <span className="cl-sub block" style={{ fontSize: 14 }}>
                  {item.sub}
                </span>
              </button>
              {mainAction(item, busy, "light")}
            </li>
          );
        }
        return (
          <li
            key={item.key}
            id={item.focusId}
            data-testid="approvals-inbox-item"
            className={`cl-card p-4 md:p-6 ${index ? "mt-4" : ""} ${focused ? "ring-2 ring-link" : ""}`}
          >
            <div data-testid={index === 0 ? "approvals-first-card" : undefined}>
              <div className="flex items-center justify-between gap-2">
                <span className={`cl-pill ${toneClass(item.tone)}`}>{item.typeLabel}</span>
                {age ? <span className={`cl-pill ${ageClass(item)}`}>{age === "Just now" ? age : `${age} waiting`}</span> : null}
              </div>
              <div className="cl-h-title mt-3">{item.heading}</div>
              <div className="cl-sub">{item.sub}</div>
              {item.tiles?.length ? (
                <div className="mb-4 mt-3.5 grid grid-cols-2 gap-2.5">
                  {item.tiles.map((tile) => (
                    <div key={tile.label} className="min-w-0 rounded-[14px] bg-[#f5f5f7] px-3 py-2.5">
                      <div className="cl-cap">{tile.label}</div>
                      <div className={`cl-num break-words font-semibold ${tile.label === "Hole" ? "text-[15px]" : "text-[17px]"}`}>{tile.value}</div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="h-3.5" />
              )}
              {item.by || item.consequence ? (
                <p className="cl-sub mb-3.5" style={{ fontSize: 14 }}>
                  {item.by ? `By ${item.by}.` : ""} {item.consequence ?? ""}
                </p>
              ) : null}
              {isRejecting ? (
                rejectBox(item, busy)
              ) : (
                <>
                  {mainAction(item, busy, "lg")}
                  {item.actions.reject ? (
                    <div className="mt-1 text-center">
                      <button type="button" disabled={busy} onClick={() => startReject(item)} className="cl-btn text red">
                        Reject…
                      </button>
                    </div>
                  ) : null}
                </>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}
