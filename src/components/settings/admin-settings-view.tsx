"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { Card } from "@/components/ui/card";
import { SettingChangeSheet, type PendingChange } from "@/components/settings/setting-change-sheet";
import { cn } from "@/lib/utils";

export interface SettingRow {
  key: string;
  code: string;
  group: string;
  label: string;
  help: string;
  value: boolean;
  isDefault: boolean;
  needsAttention: boolean;
  updatedAt: string | null;
  updatedByName: string | null;
  warnOn: string;
  warnOff: string;
  unchanged: string;
  approverCount?: { office: number; managers: number };
}

interface HistoryRow {
  id: string;
  key: string;
  from: boolean | null;
  to: boolean | null;
  reason: string | null;
  actorName: string | null;
  createdAt: string;
}

const GROUPS = ["Drilling reports", "Workshop buying", "Stock use"] as const;
const FIXED_RULES = [
  "Revenue counts only from approved drilling reports.",
  "A purchase request or an approval is never a cost by itself, and stock cost is never counted twice.",
  "Only Managers and Admins see individual pay. Office never does.",
  "A receipt cannot be posted without an approved purchase request.",
  "Admin never approves workshop restock requests, and an Office purchase request always needs a Manager.",
  "Field, Staff and Mechanic users never approve drilling reports or stock use.",
  "Reopening an approved drilling report stays Manager or Admin only.",
  "Only active Managers or Admins can be safety reviewers.",
  "Roles, permissions, accounts and passwords are not changed here."
];

function formatWhen(value: string | null) {
  if (!value) return "";
  return new Date(value).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function AdminSettingsView() {
  const router = useRouter();
  const [rows, setRows] = useState<SettingRow[]>([]);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [ready, setReady] = useState(true);
  const [loading, setLoading] = useState(true);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<PendingChange | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [settingsResponse, historyResponse] = await Promise.all([
        fetch("/api/admin/settings", { cache: "no-store" }),
        fetch("/api/admin/settings/history?limit=10", { cache: "no-store" })
      ]);
      if (settingsResponse.status === 401) return router.push("/login");
      if (settingsResponse.status === 403) return router.push("/unauthorized");
      if (!settingsResponse.ok) throw new Error("load failed");
      const settingsJson = (await settingsResponse.json()) as { data: SettingRow[]; ready: boolean };
      setRows(settingsJson.data);
      setReady(settingsJson.ready);
      if (historyResponse.ok) setHistory(((await historyResponse.json()) as { data: HistoryRow[] }).data);
    } catch {
      setNotice("Settings could not be loaded. Check your connection and try again.");
    } finally {
      setLoading(false);
    }
  }, [router]);

  useEffect(() => {
    void load();
  }, [load]);

  const officeCanDecide = rows.find((row) => row.key === "drilling.office_can_decide")?.value ?? true;
  const labelByKey = new Map(rows.map((row) => [row.key, row.label]));

  const onSaved = useCallback(
    async (message: string | null) => {
      setPending(null);
      setNotice(message);
      await load();
    },
    [load]
  );

  return (
    <div className="gf-page-stack mx-auto w-full max-w-2xl">
      <Card title="Settings" subtitle="Changes apply to the next action. Past approvals and posted records are not changed.">
        {notice ? (
          <p role="status" className="mb-3 rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-900">
            {notice}
          </p>
        ) : null}
        {!ready ? (
          <p className="mb-3 text-sm text-ink-700">Settings are not ready yet. Everything uses the standard rules.</p>
        ) : null}
        {loading && rows.length === 0 ? <p className="text-sm text-ink-600">Loading settings...</p> : null}
        <div className="space-y-4">
          {GROUPS.map((group) => (
            <section key={group} aria-label={group} className="rounded-lg border border-slate-200">
              <h2 className="border-b border-slate-200 px-3 py-2 text-sm font-semibold text-ink-900">{group}</h2>
              <ul className="divide-y divide-slate-100">
                {rows
                  .filter((row) => row.group === group)
                  .map((row) => {
                    const greyed = row.key === "drilling.office_can_approve_own" && !officeCanDecide;
                    return (
                      <li key={row.key} className={cn("flex items-start gap-3 px-3 py-3", greyed && "opacity-60")}>
                        <div className="min-w-0 flex-1">
                          <p className="text-sm font-semibold text-ink-900">{row.label}</p>
                          <p className="text-xs text-ink-600">{greyed ? "Turn on the switch above first." : row.help}</p>
                          <p className="mt-1 text-xs text-ink-500">
                            {row.needsAttention
                              ? "Needs attention: the stored value was unreadable, so the stricter rule applies."
                              : row.isDefault
                                ? "Default"
                                : `Changed by ${row.updatedByName ?? "someone"} on ${formatWhen(row.updatedAt)}`}
                          </p>
                        </div>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={row.value}
                          aria-label={row.label}
                          disabled={!ready || greyed}
                          onClick={() => setPending({ row, nextValue: !row.value })}
                          className="flex min-h-11 min-w-14 items-center justify-center disabled:cursor-not-allowed"
                        >
                          <span
                            className={cn(
                              "relative inline-block h-7 w-12 rounded-full transition-colors",
                              row.value ? "bg-brand-700" : "bg-slate-300"
                            )}
                          >
                            <span
                              className={cn(
                                "absolute top-1 h-5 w-5 rounded-full bg-white shadow transition-all",
                                row.value ? "left-6" : "left-1"
                              )}
                            />
                          </span>
                          <span className="sr-only">{row.value ? "On" : "Off"}</span>
                        </button>
                      </li>
                    );
                  })}
              </ul>
            </section>
          ))}
        </div>
        <details className="mt-4 rounded-lg border border-slate-200 px-3 py-2">
          <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold text-ink-900">Rules that never change</summary>
          <ul className="list-disc space-y-1 pb-2 pl-5 text-sm text-ink-700">
            {FIXED_RULES.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ul>
        </details>
      </Card>
      <Card title="Recent changes">
        {history.length === 0 ? (
          <p className="text-sm text-ink-600">No changes yet. Every switch uses its default.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {history.map((entry) => (
              <li key={entry.id} className="py-2 text-sm">
                <p className="font-medium text-ink-900">{labelByKey.get(entry.key) ?? entry.key}</p>
                <p className="text-ink-700">
                  {entry.from === null ? "?" : entry.from ? "On" : "Off"} to {entry.to === null ? "?" : entry.to ? "On" : "Off"} by{" "}
                  {entry.actorName ?? "Unknown"} on {formatWhen(entry.createdAt)}
                </p>
                {entry.reason ? <p className="text-xs text-ink-600">Reason: {entry.reason}</p> : null}
              </li>
            ))}
          </ul>
        )}
        <Link href="/activity-log?module=admin_settings" className="mt-2 inline-flex min-h-11 items-center text-sm text-brand-700 underline">
          Open in Activity Log
        </Link>
      </Card>
      {pending ? <SettingChangeSheet change={pending} onCancel={() => setPending(null)} onDone={onSaved} /> : null}
    </div>
  );
}
