"use client";

import { useState, type Dispatch, type SetStateAction } from "react";
import type { ReviewState } from "./receipt-intake-panel-types";
import { convertReceiptAmount, isReceiptDate, readReceiptFx } from "@/lib/receipt-currency";
import { PRODUCT_NAME } from "@/lib/brand";
import { formatCurrency } from "@/lib/utils";
import { localDateInputValue } from "@/lib/local-date";

export function ReceiptCurrencyReview({ review, setReview, canManage }: {
  review: ReviewState;
  setReview: Dispatch<SetStateAction<ReviewState | null>>;
  canManage: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [manual, setManual] = useState(false);
  const [manualRate, setManualRate] = useState("");
  const [reason, setReason] = useState("");
  const date = review.receiptDate;
  const quote = readReceiptFx(review.fx, date);
  const amount = Number(review.total);
  const foreign = review.currency === "TZS";
  const control = "block rounded-md border border-slate-300 bg-white px-2 py-1.5 text-sm";

  async function getRate() {
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(`/api/inventory/receipt-intake/fx-quote?date=${encodeURIComponent(date)}`);
      const result = await response.json();
      const nextQuote = readReceiptFx(result.quote, date);
      if (!response.ok || !nextQuote) throw new Error(result.message || "Could not verify the rate.");
      setReview((current) => current?.receiptDate === date && current.currency === "TZS"
        ? { ...current, fx: nextQuote }
        : current);
      setManual(false);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Could not verify the rate.");
    } finally {
      setBusy(false);
    }
  }

  function useManualRate() {
    const nextQuote = readReceiptFx({ source: "MANUAL", receiptDate: date, rateDate: date, tzsPerUsd: Number(manualRate), reason }, date);
    if (!nextQuote) {
      setMessage("Enter a valid TZS per USD rate and a short reason (at least 5 characters).");
      return;
    }
    setMessage("");
    setReview((current) => current ? { ...current, fx: nextQuote } : current);
    setManual(false);
  }

  return (
    <section aria-label="Receipt currency" className="space-y-2 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm">
      <label className="block font-semibold text-slate-900">
        Currency on receipt
        <select className={control} value={review.currency} onChange={(event) => {
          const currency = event.target.value;
          setMessage("");
          setManual(false);
          setReview((current) => {
            if (!current) return current;
            const receiptDate = currency === "TZS" && !current.scannedSnapshot.receiptDate &&
              current.receiptDate === localDateInputValue() ? "" : current.receiptDate;
            const clearEstimates = currency === "TZS" && current.estimatedLinePrices;
            if (clearEstimates) {
              return { ...current, currency, receiptDate, fx: null, estimatedLinePrices: false,
                lines: current.lines.map((line) => ({ ...line, unitPrice: "", lineTotal: "" })) };
            }
            return { ...current, currency, receiptDate, fx: null };
          });
          if (currency === "TZS" && review.estimatedLinePrices) {
            setMessage("Enter the actual TZS prices. USD requisition estimates were cleared.");
          }
        }}>
          <option value="">Select receipt currency</option>
          {review.currency && !["USD", "TZS"].includes(review.currency) &&
            <option value={review.currency} disabled>{review.currency} (not supported)</option>}
          <option value="USD">USD · US dollar</option>
          <option value="TZS">TZS · Tanzanian shilling</option>
        </select>
      </label>
      {foreign && (
        <>
          <label className="block text-slate-700">Receipt date
            <input type="date" className={control} value={date} onChange={(event) => {
              const receiptDate = event.target.value;
              setMessage("");
              setReview((current) => current ? { ...current, receiptDate, fx: null } : current);
            }} />
          </label>
          <p className="text-slate-700">Enter amounts and line prices as printed in TZS. {PRODUCT_NAME} posts costs in USD.</p>
          {quote && <p className="font-medium text-slate-900">
            {amount > 0 && <>{new Intl.NumberFormat("en-US").format(amount)} TZS → {formatCurrency(convertReceiptAmount(amount, quote))} USD. </>}
            {quote.tzsPerUsd.toLocaleString("en-US", { maximumFractionDigits: 8 })} TZS per USD · {quote.rateDate} · {quote.source === "BOT" ? "Bank of Tanzania mean" : "Manual rate"}
          </p>}
          {quote?.reason && <p className="text-slate-700">Rate reason: {quote.reason}</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={control} onClick={getRate} disabled={busy || !isReceiptDate(date)}>
              {busy ? "Looking up rate…" : quote ? "Look up rate again" : "Look up Bank of Tanzania rate"}
            </button>
            {canManage && <button type="button" className={control} onClick={() => setManual(!manual)} disabled={busy || !isReceiptDate(date)}>
              {manual ? "Cancel manual rate" : "Use documented rate"}
            </button>}
          </div>
          {!canManage && !quote && <p className="text-slate-600">You can submit in TZS. A manager must confirm the rate before posting.</p>}
          {manual && canManage && <div className="flex flex-wrap items-end gap-2">
            <label>TZS per USD<input type="number" min="1" step="any" className={control} value={manualRate} onChange={(e) => setManualRate(e.target.value)} /></label>
            <label>Reason for manual rate<input className={control} maxLength={300} value={reason} onChange={(e) => setReason(e.target.value)} /></label>
            <button type="button" className={control} onClick={useManualRate}>Confirm rate</button>
          </div>}
        </>
      )}
      {message && <p role="status" className="text-slate-700">{message}</p>}
    </section>
  );
}
