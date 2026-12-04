"use client";

// dec4 §1 cost toggle: Admin settings panel. One switch per role; every change needs a reason and is audited (Settings history). Hiding costs
// from the Admin role is allowed: this panel and its API never depend on the cost toggle, so an Admin can always turn costs back on.
import { useCallback, useEffect, useState } from "react";

import { useRole } from "@/components/layout/role-provider";
import { Card } from "@/components/ui/card";

type RoleEntry = { role: string; visible: boolean; isDefault: boolean };
const LABEL: Record<string, string> = { ADMIN: "Admin", MANAGER: "Manager", OFFICE: "Office", STAFF: "Staff", MECHANIC: "Mechanic", FIELD: "Field" };

export function CostVisibilityPanel() {
  const { refreshSession } = useRole();
  const [roles, setRoles] = useState<RoleEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<RoleEntry | null>(null);
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    const response = await fetch("/api/admin/cost-visibility", { cache: "no-store" }).catch(() => null);
    if (!response || !response.ok) { setError("Cost visibility could not be loaded. Try again."); return; }
    const payload = (await response.json()) as { data: RoleEntry[] };
    setRoles(payload.data);
  }, []);
  useEffect(() => { void load(); }, [load]);

  async function save() {
    if (!pending) return;
    setSaving(true);
    setError(null);
    const response = await fetch("/api/admin/cost-visibility", {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ role: pending.role, value: !pending.visible, expectedValue: pending.visible, reason })
    }).catch(() => null);
    setSaving(false);
    if (!response || !response.ok) {
      const body = response ? ((await response.json().catch(() => null)) as { message?: string } | null) : null;
      setError(body?.message ?? "Not saved. Try again.");
      await load();
      return;
    }
    setPending(null);
    setReason("");
    await load();
    await refreshSession(); // the signed-in Admin's own menus and costsVisible follow the new setting right away
  }

  return (
    <Card title="Cost visibility">
      <p className="text-sm text-ink-600">
        Who sees project money, expenses, invoices, revenue, margins and billing rates. Pay is not affected. Turning a role ON never gives it pages
        it cannot already open; turning it OFF hides cost figures and money pages for that role.
      </p>
      {error ? <p className="mt-2 text-sm text-red-700">{error}</p> : null}
      <ul className="mt-3 divide-y divide-slate-200">
        {roles.map((entry) => (
          <li key={entry.role} className="flex items-center justify-between py-2 text-sm">
            <span>
              {LABEL[entry.role] ?? entry.role}
              {entry.isDefault ? <span className="ml-2 text-xs text-ink-500">(default)</span> : null}
            </span>
            <button
              type="button"
              className={`rounded-full px-3 py-1 text-xs font-medium ${entry.visible ? "bg-emerald-100 text-emerald-800" : "bg-slate-200 text-slate-700"}`}
              aria-pressed={entry.visible}
              onClick={() => { setPending(entry); setReason(""); }}
            >
              {entry.visible ? "Costs shown" : "Costs hidden"}
            </button>
          </li>
        ))}
      </ul>
      {pending ? (
        <div className="mt-3 rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm">
          <p>
            {pending.visible ? "Hide" : "Show"} costs for the {LABEL[pending.role] ?? pending.role} role?
            {pending.role === "ADMIN" && pending.visible ? " Admins keep access to this setting and can turn costs back on." : ""}
          </p>
          <label className="mt-2 block">
            <span className="text-xs text-ink-600">Reason (5 to 300 characters)</span>
            <input className="mt-1 w-full rounded border border-slate-300 px-2 py-1" value={reason} maxLength={300} onChange={(event) => setReason(event.target.value)} />
          </label>
          <div className="mt-2 flex gap-2">
            <button type="button" disabled={saving || reason.trim().length < 5} className="rounded bg-ink-900 px-3 py-1 text-white disabled:opacity-50" onClick={() => void save()}>
              {saving ? "Saving..." : "Confirm"}
            </button>
            <button type="button" className="rounded border border-slate-300 px-3 py-1" onClick={() => setPending(null)}>Cancel</button>
          </div>
        </div>
      ) : null}
    </Card>
  );
}
