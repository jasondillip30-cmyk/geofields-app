"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

type InvoiceRow = {
  id: string;
  planCode: string;
  planInterval: string;
  status: string;
  createdAt: string;
  resolvedAt: string | null;
};

export function PlanSettingsCard() {
  const [hidden, setHidden] = useState(false);
  const [rows, setRows] = useState<InvoiceRow[] | null>(null);

  useEffect(() => {
    void (async () => {
      const res = await fetch("/api/plans/request-invoice", { credentials: "include", cache: "no-store" });
      if (res.status === 404) {
        setHidden(true);
        return;
      }
      if (!res.ok) return;
      const json = (await res.json()) as { data: InvoiceRow[] };
      setRows(json.data);
    })();
  }, []);

  if (hidden) return null;

  return (
    <div className="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-card">
      <h2 className="font-display text-lg text-ink-900">Plan and trial</h2>
      <p className="mt-1 text-sm text-ink-600">Start a trial, request an invoice, or review invoice requests.</p>
      <Link className="mt-3 inline-block text-sm font-medium text-brand-700 underline" href="/choose-plan">Choose a plan</Link>
      {rows && rows.length > 0 ? (
        <ul className="mt-4 space-y-2 text-sm text-ink-700">
          {rows.map((row) => (
            <li key={row.id}>
              {row.planCode} ({row.planInterval}) — {row.status}
              {row.status === "open" ? ", requested " + new Date(row.createdAt).toLocaleDateString() : ""}
              {row.resolvedAt ? ", resolved " + new Date(row.resolvedAt).toLocaleDateString() : ""}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-3 text-sm text-ink-500">No invoice requests yet.</p>
      )}
    </div>
  );
}
