"use client";

import { useState } from "react";

import type { ProjectConsumablePoolItem } from "./drilling-reports-page-types";

// Field usage requests (Jason, 2026-12-01 19:28 CST): while filling in the daily report, a Field
// worker who sees an item running out can ask the store for more. Office still approves it.
export function DrillingStockRequestPanel({
  projectId,
  rigId,
  triggerLabel = "Running out of something? Request stock",
  triggerClassName = "mt-3 text-xs font-semibold text-brand-700 underline"
}: {
  projectId: string;
  rigId: string;
  triggerLabel?: string;
  triggerClassName?: string;
}) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<ProjectConsumablePoolItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [itemId, setItemId] = useState("");
  const [quantity, setQuantity] = useState("");
  const [note, setNote] = useState("");
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  async function openPanel() {
    setOpen(true);
    setMessage(null);
    setLoading(true);
    try {
      const response = await fetch(
        `/api/drilling-reports/consumables?projectId=${encodeURIComponent(projectId)}&includeZeroAvailable=1&includeCatalog=1`,
        { cache: "no-store" }
      );
      const json = (await response.json().catch(() => null)) as { data?: ProjectConsumablePoolItem[] } | null;
      setItems(response.ok && Array.isArray(json?.data) ? json.data : []);
    } finally {
      setLoading(false);
    }
  }

  async function sendRequest() {
    const amount = Number(quantity);
    if (!itemId || !Number.isFinite(amount) || amount <= 0) {
      setMessage({ tone: "error", text: "Choose an item and a quantity above zero." });
      return;
    }
    setSending(true);
    setMessage(null);
    try {
      const response = await fetch("/api/inventory/usage-requests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          reasonType: "DRILLING_REPORT",
          projectId,
          rigId,
          itemId,
          quantity: amount,
          reasonDetails: note.trim() || "Requested from the daily drilling report."
        })
      });
      const json = (await response.json().catch(() => null)) as { message?: string } | null;
      if (!response.ok) {
        setMessage({ tone: "error", text: json?.message || "The stock request could not be sent." });
        return;
      }
      setMessage({ tone: "ok", text: "Stock request sent to the office for approval." });
      setItemId("");
      setQuantity("");
      setNote("");
    } finally {
      setSending(false);
    }
  }

  if (!projectId || !rigId) return null;
  if (!open) {
    return (
      <button type="button" onClick={() => void openPanel()} className={triggerClassName}>
        {triggerLabel}
      </button>
    );
  }
  return (
    <div className="mt-3 rounded-lg border border-slate-200 bg-white px-3 py-3">
      <p className="text-xs font-semibold text-ink-900">Request stock for this project</p>
      <div className="mt-2 grid gap-2 md:grid-cols-3">
        <select
          aria-label="Item to request"
          value={itemId}
          onChange={(event) => setItemId(event.target.value)}
          disabled={loading}
          className="rounded-lg border border-slate-200 px-2 py-2 text-sm"
        >
          <option value="">{loading ? "Loading items..." : items.length ? "Choose an item" : "No catalog items yet"}</option>
          {items.map((item) => (
            <option key={item.itemId} value={item.itemId}>
              {item.itemName} ({item.stockOnHand} in stock)
            </option>
          ))}
        </select>
        <input
          aria-label="Quantity to request"
          type="number"
          min="0"
          step="any"
          value={quantity}
          onChange={(event) => setQuantity(event.target.value)}
          placeholder="Quantity"
          className="rounded-lg border border-slate-200 px-2 py-2 text-sm"
        />
        <input
          aria-label="Note for the office"
          value={note}
          onChange={(event) => setNote(event.target.value)}
          placeholder="Note (optional)"
          className="rounded-lg border border-slate-200 px-2 py-2 text-sm"
        />
      </div>
      {message ? (
        <p role={message.tone === "error" ? "alert" : "status"} className={`mt-2 text-xs ${message.tone === "error" ? "text-red-700" : "text-emerald-700"}`}>
          {message.text}
        </p>
      ) : null}
      <div className="mt-2 flex gap-2">
        <button
          type="button"
          onClick={() => void sendRequest()}
          disabled={sending || loading}
          className="rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-60"
        >
          {sending ? "Sending..." : "Send request"}
        </button>
        <button type="button" onClick={() => setOpen(false)} className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs">
          Close
        </button>
      </div>
    </div>
  );
}
