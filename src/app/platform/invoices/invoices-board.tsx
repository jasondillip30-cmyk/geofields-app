"use client";

import { useCallback, useEffect, useState } from "react";

type Row = {
  id: string;
  companyId: string;
  companyName: string;
  companyCode: string;
  companyStatus: string;
  companyPlanCode: string | null;
  planCode: string;
  planInterval: string;
  requestedByName: string | null;
  createdAt: string;
};

const PAID_PLANS = [
  { code: "starter", name: "Starter" },
  { code: "professional", name: "Professional" },
  { code: "business", name: "Business" }
] as const;

export function PlatformInvoicesBoard() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [missing, setMissing] = useState(false);
  const [message, setMessage] = useState("");
  const [planByCompany, setPlanByCompany] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    const res = await fetch("/api/platform/invoice-requests", { credentials: "include", cache: "no-store" });
    if (res.status === 404) {
      setMissing(true);
      return;
    }
    if (!res.ok) {
      setMessage("Could not load the list.");
      return;
    }
    const json = (await res.json()) as { data: Row[] };
    setRows(json.data);
  }, []);

  useEffect(() => { void load(); }, [load]);

  async function mark(companyId: string, action: "mark_paid" | "mark_unpaid", planCode?: string) {
    setMessage("");
    const res = await fetch(`/api/platform/companies/${companyId}/billing`, {
      method: "POST",
      credentials: "include",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action, ...(action === "mark_paid" && planCode ? { planCode } : {}) })
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      setMessage(payload.message || "That did not work.");
      return;
    }
    await load();
  }

  if (missing) return <p className="text-sm text-ink-700">Not found.</p>;
  if (!rows) return <p className="text-sm text-ink-600">Loading...</p>;

  return (
    <div className="mx-auto max-w-4xl">
      <h1 className="font-display text-2xl text-ink-900">Invoice requests</h1>
      <p className="mt-2 text-sm text-ink-600">Internal list only. Mark paid does not take a payment; it unlocks the company in the app. A suspended company stays refused. An ex-pilot company needs a paid plan before it can be marked paid.</p>
      {message && <p className="mt-3 text-sm text-ink-800">{message}</p>}
      <table className="mt-4 w-full text-left text-sm">
        <thead>
          <tr className="border-b text-ink-600">
            <th className="py-2">Company</th>
            <th>Plan</th>
            <th>Requested by</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {rows.length === 0 && <tr><td className="py-3" colSpan={4}>No open requests.</td></tr>}
          {rows.map((row) => {
            const needsPlan = row.companyPlanCode === "pilot";
            const chosen = planByCompany[row.companyId] ?? "";
            return (
              <tr key={row.id} className="border-b">
                <td className="py-2">{row.companyName} ({row.companyCode})</td>
                <td>{row.planCode} · {row.planInterval}</td>
                <td>{row.requestedByName} · {new Date(row.createdAt).toLocaleString()}</td>
                <td className="space-x-2">
                  {needsPlan ? (
                    <label className="inline-flex items-center gap-1">
                      <span className="text-ink-600">Paid plan</span>
                      <select
                        required
                        aria-label="Paid plan"
                        className="rounded border border-slate-200 px-1 py-0.5"
                        value={chosen}
                        onChange={(event) => setPlanByCompany((current) => ({ ...current, [row.companyId]: event.target.value }))}
                      >
                        <option value="">Choose a plan</option>
                        {PAID_PLANS.map((plan) => (
                          <option key={plan.code} value={plan.code}>{plan.name}</option>
                        ))}
                      </select>
                    </label>
                  ) : null}
                  <button
                    type="button"
                    className="text-brand-700 underline disabled:cursor-not-allowed disabled:opacity-50"
                    disabled={needsPlan && !chosen}
                    onClick={() => {
                      if (needsPlan && !chosen) return;
                      void mark(row.companyId, "mark_paid", needsPlan ? chosen : undefined);
                    }}
                  >
                    Mark paid
                  </button>
                  <button type="button" className="text-ink-600 underline" onClick={() => void mark(row.companyId, "mark_unpaid")}>Mark unpaid</button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
