"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";

import { Button } from "@/components/ui/button";
import type { SettingRow } from "@/components/settings/admin-settings-view";
import { cn } from "@/lib/utils";

export interface PendingChange {
  row: SettingRow;
  nextValue: boolean;
}

const REASON_MIN = 5;
const REASON_MAX = 300;

// Confirm sheet: the switch never flips on a single tap. A reason is required, and the value
// changes on screen only after the server confirms (no optimistic flip, no offline queue).
export function SettingChangeSheet({
  change,
  onCancel,
  onDone
}: {
  change: PendingChange;
  onCancel: () => void;
  onDone: (message: string | null) => Promise<void>;
}) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const trimmed = reason.trim();
  const valid = trimmed.length >= REASON_MIN && trimmed.length <= REASON_MAX;
  const loosening = change.nextValue;
  const { row } = change;

  async function confirm() {
    if (!valid || saving) return;
    if (typeof navigator !== "undefined" && !navigator.onLine) {
      setError("You need a connection to change settings.");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const response = await fetch(`/api/admin/settings/${encodeURIComponent(row.key)}`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ value: change.nextValue, expectedValue: row.value, reason: trimmed })
      });
      if (response.status === 401) return router.push("/login");
      if (response.status === 403) return router.push("/unauthorized");
      if (response.status === 409) return await onDone("Someone changed this just now. The page has been refreshed.");
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        setError(body?.message || "Not saved. Try again.");
        return;
      }
      await onDone(null);
    } catch {
      setError("Not saved. Try again.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40" role="dialog" aria-modal="true" aria-label="Confirm setting change">
      <div className={cn("w-full max-w-lg rounded-t-2xl p-4 shadow-xl", loosening ? "bg-amber-50" : "bg-white")}>
        <h2 className="text-base font-semibold text-ink-900">
          Turn {change.nextValue ? "ON" : "OFF"}: {row.label}?
        </h2>
        <p className="mt-2 text-sm text-ink-800">
          <span className="font-semibold">What changes: </span>
          {change.nextValue ? row.warnOn : row.warnOff}
        </p>
        <p className="mt-1 text-sm text-ink-700">
          <span className="font-semibold">What does not change: </span>
          {row.unchanged}
        </p>
        {!change.nextValue && row.approverCount ? (
          <p className="mt-2 rounded-md bg-amber-100 px-2 py-1 text-sm text-amber-900">
            {row.approverCount.office} Office user(s) and {row.approverCount.managers} Manager(s) can approve stock use for
            Office&apos;s own requests. If nobody else is active, those requests will wait.
          </p>
        ) : null}
        <label className="mt-3 block text-sm font-medium text-ink-900" htmlFor="setting-reason">
          Why are you changing this?
        </label>
        <textarea
          id="setting-reason"
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          maxLength={REASON_MAX}
          rows={3}
          className="mt-1 w-full rounded-md border border-slate-300 p-2 text-sm"
        />
        <p className="text-xs text-ink-500">
          {REASON_MIN} to {REASON_MAX} characters ({trimmed.length})
        </p>
        {error ? (
          <p role="alert" className="mt-2 text-sm text-red-700">
            {error}
          </p>
        ) : null}
        <div className="mt-3 flex gap-2">
          <Button type="button" variant="outline" className="min-h-11 flex-1" onClick={onCancel} disabled={saving}>
            Cancel
          </Button>
          <Button type="button" className="min-h-11 flex-1" onClick={() => void confirm()} disabled={!valid || saving}>
            {saving ? "Saving..." : "Confirm"}
          </Button>
        </div>
      </div>
    </div>
  );
}
