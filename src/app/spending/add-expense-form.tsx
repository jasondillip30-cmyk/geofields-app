"use client";

import { useState } from "react";

import { DEFAULT_EXPENSE_CATEGORIES } from "@/lib/expense-categories";

export function AddExpenseForm({
  projectId,
  onClose,
  onSaved
}: {
  projectId: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const today = new Date().toISOString().slice(0, 10);
  const [date, setDate] = useState(today);
  const [category, setCategory] = useState<string>(DEFAULT_EXPENSE_CATEGORIES[0]);
  const [amount, setAmount] = useState("");
  const [vendor, setVendor] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const response = await fetch("/api/expenses", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          date,
          category,
          amount,
          vendor: vendor.trim() || undefined,
          notes: notes.trim() || undefined,
          projectId
        })
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(payload?.message || "Could not add the expense.");
      }
      onSaved();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add the expense.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/45 p-4 sm:items-center">
      <form onSubmit={onSubmit} className="w-full max-w-lg space-y-3 rounded-2xl bg-white p-4 shadow-2xl" data-testid="add-expense-form">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-lg font-semibold text-ink-900">Add expense</h2>
          <button type="button" className="gf-btn-secondary min-h-11" onClick={onClose} disabled={saving}>
            Cancel
          </button>
        </div>
        <label className="block text-sm text-ink-700">
          <span className="mb-1 block">Date</span>
          <input type="date" required value={date} onChange={(event) => setDate(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2" />
        </label>
        <label className="block text-sm text-ink-700">
          <span className="mb-1 block">Category</span>
          <select required value={category} onChange={(event) => setCategory(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2">
            {DEFAULT_EXPENSE_CATEGORIES.map((entry) => (
              <option key={entry} value={entry}>
                {entry}
              </option>
            ))}
          </select>
        </label>
        <label className="block text-sm text-ink-700">
          <span className="mb-1 block">Amount</span>
          <input type="number" inputMode="decimal" step="any" min="0" required value={amount} onChange={(event) => setAmount(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2" />
        </label>
        <label className="block text-sm text-ink-700">
          <span className="mb-1 block">Vendor (optional)</span>
          <input value={vendor} onChange={(event) => setVendor(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2" />
        </label>
        <label className="block text-sm text-ink-700">
          <span className="mb-1 block">Notes (optional)</span>
          <textarea value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} className="w-full rounded-lg border border-slate-200 px-3 py-2" />
        </label>
        {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
        <button type="submit" disabled={saving} className="gf-btn-primary min-h-11 w-full">
          {saving ? "Saving..." : "Save expense"}
        </button>
      </form>
    </div>
  );
}
