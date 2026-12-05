"use client";

// Give up admin (Jason, Dec 5): an Admin picks another role and steps down, only while another ACTIVE Admin stays.
// The last Admin sees why they cannot; the API (/api/members/step-down) refuses it too, under a row lock.
import { useCallback, useEffect, useState } from "react";

import { useRole } from "@/components/layout/role-provider";
import { Card } from "@/components/ui/card";

type State = { isAdmin: boolean; otherActiveAdmins: number; canStepDown: boolean };
const ROLES = [
  { value: "MANAGER", label: "Manager" }, { value: "OFFICE", label: "Office" }, { value: "MECHANIC", label: "Mechanic" }, { value: "FIELD", label: "Field" }
];
export const LAST_ADMIN_UI_MESSAGE = "You are the only active Admin, so you cannot step down. Make someone else an Admin first.";

export function StepDownPanel() {
  const { refreshSession } = useRole();
  const [state, setState] = useState<State | null>(null);
  const [role, setRole] = useState("MANAGER");
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch("/api/members/step-down", { credentials: "include", cache: "no-store" }).catch(() => null);
    if (response?.ok) setState(((await response.json()) as { data: State }).data);
  }, []);
  useEffect(() => { void load(); }, [load]);
  if (!state?.isAdmin) return null;

  async function stepDown() {
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/api/members/step-down", {
        method: "POST", credentials: "include", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ role })
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok) { setError(payload.message || "Could not step down."); await load(); return; }
      await refreshSession();
      window.location.assign("/");
    } finally {
      setBusy(false);
      setConfirming(false);
    }
  }

  return (
    <Card title="Give up Admin" subtitle="Step down to another role in this company. Another active Admin must stay.">
      {!state.canStepDown ? (
        <p className="text-sm text-ink-700" role="status">{LAST_ADMIN_UI_MESSAGE}</p>
      ) : (
        <div className="flex flex-wrap items-end gap-3 text-sm">
          <label className="text-ink-700">New role
            <select value={role} onChange={(e) => setRole(e.target.value)} className="mt-1 block rounded-lg border border-slate-200 px-3 py-2">
              {ROLES.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
            </select>
          </label>
          {!confirming ? (
            <button type="button" className="rounded-lg border border-red-200 px-3 py-2 font-medium text-red-700 hover:bg-red-50" onClick={() => setConfirming(true)}>Step down</button>
          ) : (
            <button type="button" disabled={busy} className="rounded-lg bg-red-600 px-3 py-2 font-semibold text-white hover:bg-red-700 disabled:opacity-60" onClick={() => void stepDown()}>
              Confirm: I am no longer an Admin
            </button>
          )}
          <p className="w-full text-xs text-ink-600">{state.otherActiveAdmins} other active Admin{state.otherActiveAdmins === 1 ? "" : "s"} will keep running the company.</p>
        </div>
      )}
      {error && <p className="mt-2 text-sm text-red-700">{error}</p>}
    </Card>
  );
}
