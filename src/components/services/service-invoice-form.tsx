"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { useRole } from "@/components/layout/role-provider";
import { RECEIPT_PREPARING_MESSAGE, RECEIPT_UPLOAD_HINT } from "@/lib/receipt-upload-constants";
import { useReceiptFilePreparer } from "@/lib/use-receipt-file-preparer";
import { serviceTypeLabel } from "@/lib/service-requisition";
import { readServiceApiError, type ServiceRequestRow } from "./service-types";

const fieldClass = "w-full rounded-lg border border-slate-200 px-3 py-2 text-base";

interface FxQuote {
  source: "BOT" | "MANUAL";
  receiptDate: string;
  rateDate: string;
  tzsPerUsd: number;
  reason?: string;
}

// Posts the invoice for an approved service request as an expense-only receipt. The actual invoice
// amount (not the estimate) becomes the cost. Office's post is queued for a Manager to finalize.
export function ServiceInvoiceForm({
  row,
  onDone,
  onCancel
}: {
  row: ServiceRequestRow;
  onDone: (message: string) => void;
  onCancel: () => void;
}) {
  const { role } = useRole();
  const canEnterManualRate = role === "MANAGER" || role === "ADMIN";
  const [receipt, setReceipt] = useState<{ receiptUrl: string; receiptFileName: string } | null>(null);
  const [uploading, setUploading] = useState(false);
  const picker = useReceiptFilePreparer();
  const [supplier, setSupplier] = useState(row.requestedVendorName || "");
  const [invoiceDate, setInvoiceDate] = useState(row.service?.serviceDate || "");
  const [invoiceNumber, setInvoiceNumber] = useState("");
  const [currency, setCurrency] = useState<"USD" | "TZS">("USD");
  const [total, setTotal] = useState("");
  const [fx, setFx] = useState<FxQuote | null>(null);
  const [manualRate, setManualRate] = useState("");
  const [manualReason, setManualReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Block 7: a photo is shrunk first; a PDF or file over 4 MB is refused here, before anything is sent.
  // Block 8 (Scout N3): when the file is blocked the picker is cleared too, so it does not keep showing the refused file's name.
  async function pick(picked: File, input: HTMLInputElement) {
    setError(null);
    const file = await picker.prepare(picked);
    if (file) await upload(file);
    else if (input.files?.[0] === picked) input.value = ""; // not when a newer pick replaced it
  }

  async function upload(file: File) {
    setUploading(true);
    setError(null);
    try {
      const form = new FormData();
      form.set("file", file);
      const response = await fetch("/api/requisitions/service-invoice-file", { method: "POST", body: form });
      if (!response.ok) {
        setError(await readServiceApiError(response, "The invoice file could not be saved."));
        return;
      }
      setReceipt(((await response.json()) as { data: { receiptUrl: string; receiptFileName: string } }).data);
    } catch {
      setError("The invoice file could not be saved. Try again.");
    } finally {
      setUploading(false);
    }
  }

  async function lookUpRate() {
    setError(null);
    const response = await fetch(`/api/inventory/receipt-intake/fx-quote?date=${encodeURIComponent(invoiceDate)}`, { cache: "no-store" });
    if (!response.ok) {
      setFx(null);
      setError(await readServiceApiError(response, "No rate could be verified."));
      return;
    }
    setFx(((await response.json()) as { quote: FxQuote }).quote);
  }

  function useManualRate() {
    const rate = Number(manualRate);
    if (!(rate >= 1) || manualReason.trim().length < 5) {
      setError("Enter the rate (TZS per USD) and a reason of at least 5 characters.");
      return;
    }
    setFx({ source: "MANUAL", receiptDate: invoiceDate, rateDate: invoiceDate, tzsPerUsd: rate, reason: manualReason.trim() });
    setError(null);
  }

  const totalNumber = Number(total);
  const ready =
    Boolean(receipt) && supplier.trim().length > 0 && Boolean(invoiceDate) && totalNumber > 0 && (currency === "USD" || Boolean(fx));

  async function submit() {
    if (!receipt || !row.context.projectId) return;
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/inventory/receipt-intake/commit", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          requisitionId: row.id,
          receiptType: "EXPENSE_ONLY",
          receiptPurpose: "BUSINESS_EXPENSE_ONLY",
          workflowType: "PROJECT_PURCHASE",
          createExpense: true,
          linkContext: { projectId: row.context.projectId, rigId: row.context.rigId },
          receipt: {
            url: receipt.receiptUrl,
            fileName: receipt.receiptFileName,
            supplierName: supplier.trim(),
            receiptNumber: invoiceNumber.trim(),
            receiptDate: invoiceDate,
            currency,
            total: totalNumber,
            ...(currency === "TZS" && fx ? { fx } : {})
          },
          lines: []
        })
      });
      const body = (await response.json().catch(() => null)) as { message?: string; data?: { submissionStatus?: string } } | null;
      if (!response.ok) {
        setError(body?.message || "The invoice could not be posted.");
        return;
      }
      onDone(
        body?.data?.submissionStatus === "PENDING_REVIEW"
          ? "Invoice sent to a Manager to finalize. It is not a cost until they do."
          : `${currency} ${totalNumber.toLocaleString("en-US")} is now posted to ${row.contextLabels.projectName || "the project"}.`
      );
    } catch {
      setError("The invoice could not be posted. Check your connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-3" data-testid="service-invoice-form">
      <h4 className="text-base font-semibold text-ink-900">
        Post invoice: {row.service ? serviceTypeLabel(row.service.serviceType) : row.requisitionCode}
      </h4>
      <label className="block text-sm text-ink-700">
        <span className="mb-1 block">Invoice or receipt photo (required)</span>
        <input type="file" accept="application/pdf,image/*" disabled={uploading || picker.preparing} onChange={(event) => { const file = event.target.files?.[0]; if (file) void pick(file, event.target); }} />
        <span className="mt-1 block text-xs text-ink-600">{RECEIPT_UPLOAD_HINT}</span>
        {picker.preparing && <span className="mt-1 block text-ink-700" role="status">{RECEIPT_PREPARING_MESSAGE}</span>}
        {picker.error && <span className="mt-1 block text-red-700" role="alert">{picker.error}</span>}
        {receipt && <span className="mt-1 block text-emerald-700">Attached: {receipt.receiptFileName}</span>}
      </label>
      <label className="block text-sm text-ink-700">
        <span className="mb-1 block">Supplier</span>
        <input value={supplier} onChange={(event) => setSupplier(event.target.value)} className={fieldClass} />
      </label>
      <div className="grid grid-cols-2 gap-2">
        <label className="block text-sm text-ink-700">
          <span className="mb-1 block">Invoice date</span>
          <input type="date" value={invoiceDate} onChange={(event) => { setInvoiceDate(event.target.value); setFx(null); }} className={fieldClass} />
        </label>
        <label className="block text-sm text-ink-700">
          <span className="mb-1 block">Invoice number</span>
          <input value={invoiceNumber} onChange={(event) => setInvoiceNumber(event.target.value)} className={fieldClass} />
        </label>
      </div>
      <div className="grid grid-cols-[1fr_6rem] gap-2">
        <label className="block text-sm text-ink-700">
          <span className="mb-1 block">Actual invoice amount</span>
          <input inputMode="decimal" value={total} onChange={(event) => setTotal(event.target.value)} className={fieldClass} />
        </label>
        <label className="block text-sm text-ink-700">
          <span className="mb-1 block">Currency</span>
          <select value={currency} onChange={(event) => { setCurrency(event.target.value as "USD" | "TZS"); setFx(null); }} className={fieldClass}>
            <option value="USD">USD</option>
            <option value="TZS">TZS</option>
          </select>
        </label>
      </div>
      {currency === "TZS" && (
        <div className="space-y-2 rounded-lg bg-slate-50 p-2 text-sm">
          <Button type="button" variant="outline" size="sm" disabled={!invoiceDate} onClick={() => void lookUpRate()}>Look up Bank of Tanzania rate</Button>
          {fx && <p className="text-emerald-700">Rate: {fx.tzsPerUsd} TZS per USD ({fx.source}, {fx.rateDate}). Posts as USD {totalNumber > 0 ? (totalNumber / fx.tzsPerUsd).toFixed(2) : "—"}.</p>}
          {canEnterManualRate && (
            <div className="space-y-1">
              <input placeholder="Documented rate (TZS per USD)" inputMode="decimal" value={manualRate} onChange={(event) => setManualRate(event.target.value)} className={fieldClass} />
              <input placeholder="Reason for the manual rate" value={manualReason} onChange={(event) => setManualReason(event.target.value)} className={fieldClass} />
              <Button type="button" variant="outline" size="sm" onClick={useManualRate}>Use this rate</Button>
            </div>
          )}
        </div>
      )}
      <p className="text-sm text-amber-800">The invoice amount, not the estimate, becomes the project cost.</p>
      {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-sm text-rose-800">{error}</p>}
      <div className="flex gap-2">
        <Button type="button" disabled={!ready || saving} onClick={() => void submit()}>{saving ? "Posting…" : "Post invoice"}</Button>
        <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  );
}
