"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";

import { DataTable } from "@/components/ui/table";
import {
  confirmDeleteHoursMessage,
  formatHoursPeriod,
  formatSafetyRate,
  hoursMutationError,
  hoursScopeLabel,
  hoursSourceLabel,
  shouldScrollHoursBanner,
  showHoursEditor,
  utcMonthPeriod
} from "@/lib/safety/hours-screen";
import { SafetyAreaNav } from "../safety-area-nav";
import { fields } from "../safety-report-form";

type Project = { id: string; name: string };
type HoursFigure = {
  id: string;
  projectId: string | null;
  periodStart: string;
  periodEnd: string;
  hours: string;
  version: number;
  note: string | null;
};
type RatesPayload = {
  scope: { periodStart: string; periodEnd: string; projectId: string | null };
  counts: { lostTime: number; recordable: number };
  ltifr: string;
  trifr: string;
  canManageHours?: boolean;
  hours: { used: string | null; source: string | null; needed: boolean };
  note: string | null;
};

type RateRow = RatesPayload & { scopeLabel: string };

const month = utcMonthPeriod();

async function readJson(response: Response) {
  return (await response.json().catch(() => null)) as { message?: string; data?: unknown } | null;
}

export default function SafetyHoursPage() {
  const [from, setFrom] = useState(month.periodStart);
  const [to, setTo] = useState(month.periodEnd);
  const [projectId, setProjectId] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [rateRows, setRateRows] = useState<RateRow[]>([]);
  const [canManage, setCanManage] = useState(false);
  const [figures, setFigures] = useState<HoursFigure[]>([]);
  const [hoursInput, setHoursInput] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const banners = useRef<HTMLDivElement>(null);

  // F-L7: at phone width the form is far below the banners, so bring a new message into view.
  useEffect(() => {
    if (shouldScrollHoursBanner(error, notice)) banners.current?.scrollIntoView({ block: "center", behavior: "smooth" });
  }, [error, notice]);

  const projectName = useCallback(
    (id: string | null) => (id ? projects.find((project) => project.id === id)?.name : null) ?? null,
    [projects]
  );

  const loadFigures = useCallback(async () => {
    const response = await fetch("/api/safety-incidents/hours", { cache: "no-store" });
    const body = await readJson(response);
    if (!response.ok) {
      if (response.status === 403) {
        setFigures([]);
        return;
      }
      throw new Error(hoursMutationError(response.status, body?.message));
    }
    setFigures(Array.isArray(body?.data) ? (body.data as HoursFigure[]) : []);
  }, []);

  const lookupRates = useCallback(
    async (periodStart: string, periodEnd: string, scopeProjectId: string, options?: { replace?: boolean }) => {
      const params = new URLSearchParams({ from: periodStart, to: periodEnd });
      if (scopeProjectId) params.set("projectId", scopeProjectId);
      const response = await fetch(`/api/safety-incidents/rates?${params}`, { cache: "no-store" });
      const body = await readJson(response);
      if (!response.ok) throw new Error(hoursMutationError(response.status, body?.message) || "Could not load the rates.");
      const data = body?.data as RatesPayload;
      setCanManage(showHoursEditor(null, data.canManageHours));
      const row: RateRow = { ...data, scopeLabel: hoursScopeLabel(data.scope.projectId, projectName(data.scope.projectId)) };
      setRateRows((current) => {
        const keyOf = (entry: RateRow) => `${entry.scope.periodStart}|${entry.scope.periodEnd}|${entry.scope.projectId ?? ""}`;
        const next = options?.replace ? [] : current.filter((entry) => keyOf(entry) !== keyOf(row));
        return [row, ...next];
      });
      return data;
    },
    [projectName]
  );

  useEffect(() => {
    const controller = new AbortController();
    void (async () => {
      try {
        const list = await fetch("/api/projects", { cache: "no-store", signal: controller.signal });
        if (list.ok) {
          const body = (await list.json()) as { data?: Project[] };
          setProjects((body.data ?? []).map((project) => ({ id: project.id, name: project.name })));
        }
      } catch (error) {
        if ((error as { name?: string }).name === "AbortError") return;
      }
    })();
    return () => controller.abort();
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      setError("");
      try {
        const data = await lookupRates(month.periodStart, month.periodEnd, "", { replace: true });
        if (!cancelled && showHoursEditor(null, data.canManageHours)) await loadFigures();
      } catch (error) {
        if (!cancelled) setError(error instanceof Error ? error.message : "Could not load the rates.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
    // First paint only: later lookups are explicit (Show rates / save / delete).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function onLookup(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const data = await lookupRates(from, to, projectId);
      setNotice(data.note || `Rates for ${formatHoursPeriod(from, to)} (${hoursScopeLabel(projectId || null, projectName(projectId || null))}).`);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not load the rates.");
    } finally {
      setBusy(false);
    }
  }

  async function onSave(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch("/api/safety-incidents/hours", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          periodStart: from,
          periodEnd: to,
          hours: hoursInput,
          note: note.trim() || undefined,
          ...(projectId ? { projectId } : {})
        })
      });
      const body = await readJson(response);
      if (!response.ok) throw new Error(hoursMutationError(response.status, body?.message));
      const created = response.status === 201;
      setNotice(created ? "Hours worked saved." : "Hours worked replaced.");
      setHoursInput("");
      setNote("");
      await loadFigures();
      await lookupRates(from, to, projectId);
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not save hours worked.");
    } finally {
      setBusy(false);
    }
  }

  async function onDelete(figure: HoursFigure) {
    const label = hoursScopeLabel(figure.projectId, projectName(figure.projectId));
    if (!window.confirm(confirmDeleteHoursMessage(figure.periodStart, figure.periodEnd, label))) return;
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const response = await fetch(`/api/safety-incidents/hours?id=${encodeURIComponent(figure.id)}`, { method: "DELETE" });
      const body = await readJson(response);
      if (!response.ok) throw new Error(hoursMutationError(response.status, body?.message));
      setNotice("Hours figure removed.");
      await loadFigures();
      await lookupRates(figure.periodStart, figure.periodEnd, figure.projectId ?? "");
    } catch (error) {
      setError(error instanceof Error ? error.message : "Could not remove the hours figure.");
    } finally {
      setBusy(false);
    }
  }

  function fillForm(figure: HoursFigure) {
    setFrom(figure.periodStart);
    setTo(figure.periodEnd);
    setProjectId(figure.projectId ?? "");
    setHoursInput(figure.hours);
    setNote(figure.note ?? "");
    setNotice(`Editing ${formatHoursPeriod(figure.periodStart, figure.periodEnd)} (${hoursScopeLabel(figure.projectId, projectName(figure.projectId))}).`);
    document.getElementById("hours-editor")?.focus();
  }

  const rateTable = useMemo(
    () =>
      rateRows.map((row) => [
        formatHoursPeriod(row.scope.periodStart, row.scope.periodEnd),
        row.scopeLabel,
        row.hours.used ?? "—",
        hoursSourceLabel(row.hours.source),
        String(row.counts.lostTime),
        String(row.counts.recordable),
        formatSafetyRate(row.ltifr),
        formatSafetyRate(row.trifr)
      ]),
    [rateRows]
  );

  const figureRows =
      figures.map((figure) => [
        formatHoursPeriod(figure.periodStart, figure.periodEnd),
        hoursScopeLabel(figure.projectId, projectName(figure.projectId)),
        figure.hours,
        String(figure.version),
        figure.note || "—",
        <div key={figure.id} className="flex flex-wrap gap-2">
          <button type="button" className="gf-btn-secondary min-h-11" disabled={busy} onClick={() => fillForm(figure)}>
            Replace
          </button>
          <button type="button" className="gf-btn-secondary min-h-11" disabled={busy} onClick={() => void onDelete(figure)}>
            Delete
          </button>
        </div>
      ]);

  return (
    <main className="mx-auto max-w-5xl space-y-4 pb-6">
      <SafetyAreaNav current="hours" />
      <header className="border-b border-slate-200 pb-3">
        <h2 className="text-xl font-semibold">Hours worked and injury rates</h2>
        <p className="mt-1 text-sm text-ink-700">
          LTIFR and TRIFR use hours worked for a period (whole company, or one project). Missing or zero hours show n/a, never 0.
        </p>
      </header>

      <div ref={banners} className="scroll-mt-28 space-y-2">
        {error && (
          <div role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-900">
            {error}
          </div>
        )}
        {notice && (
          <p role="status" className="rounded-lg bg-slate-50 p-3 text-sm text-ink-800">
            {notice}
          </p>
        )}
      </div>
      {loading && <p role="status">Loading rates...</p>}

      <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
        <h3 className="font-semibold">LTIFR and TRIFR</h3>
        <form className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4" onSubmit={(event) => void onLookup(event)}>
          <label className="text-sm">
            Period start
            <input className={fields} type="date" required value={from} onChange={(event) => setFrom(event.target.value)} />
          </label>
          <label className="text-sm">
            Period end
            <input className={fields} type="date" required value={to} onChange={(event) => setTo(event.target.value)} />
          </label>
          <label className="text-sm sm:col-span-2 lg:col-span-1">
            Scope
            <select className={fields} value={projectId} onChange={(event) => setProjectId(event.target.value)}>
              <option value="">Whole company</option>
              {projects.map((project) => (
                <option key={project.id} value={project.id}>
                  {project.name}
                </option>
              ))}
            </select>
          </label>
          <div className="flex items-end">
            <button className="gf-btn-secondary min-h-11 w-full sm:w-auto" disabled={busy}>
              Show rates
            </button>
          </div>
        </form>
        {rateRows[0]?.note && <p className="text-sm text-ink-700">{rateRows[0].note}</p>}
        {rateRows.length > 0 && (
          <DataTable
            compact
            columns={["Period", "Scope", "Hours", "Source", "Lost time", "Recordable", "LTIFR", "TRIFR"]}
            rows={rateTable}
          />
        )}
      </section>

      {canManage && (
        <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
          <h3 className="font-semibold">Enter or replace hours worked</h3>
          <p className="text-sm text-ink-700">
            A saved manual figure is the confirmed hours for that exact period and scope. Replacing it keeps a new version. This does not pull timesheet or crew hours yet.
          </p>
          <form id="hours-editor" tabIndex={-1} className="scroll-mt-28 space-y-3" onSubmit={(event) => void onSave(event)}>
            <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
              <label className="text-sm">
                Period start
                <input className={fields} type="date" required value={from} onChange={(event) => setFrom(event.target.value)} />
              </label>
              <label className="text-sm">
                Period end
                <input className={fields} type="date" required value={to} onChange={(event) => setTo(event.target.value)} />
              </label>
              <label className="text-sm sm:col-span-2">
                Scope
                <select className={fields} value={projectId} onChange={(event) => setProjectId(event.target.value)}>
                  <option value="">Whole company</option>
                  {projects.map((project) => (
                    <option key={project.id} value={project.id}>
                      {project.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="text-sm">
                Hours worked
                <input className={fields} inputMode="decimal" required value={hoursInput} onChange={(event) => setHoursInput(event.target.value)} placeholder="e.g. 1500.50" />
              </label>
              <label className="text-sm">
                Note (optional)
                <input className={fields} maxLength={200} value={note} onChange={(event) => setNote(event.target.value)} />
              </label>
            </fieldset>
            <button className="gf-btn-primary min-h-11" disabled={busy}>
              {busy ? "Saving..." : "Save hours"}
            </button>
          </form>
          <h4 className="font-medium">Saved figures</h4>
          {figures.length ? (
            <DataTable
              compact
              columns={["Period", "Scope", "Hours", "Version", "Note", "Actions"]}
              rows={figureRows}
            />
          ) : (
            <p className="text-sm text-ink-700">No manual hours have been saved yet.</p>
          )}
        </section>
      )}
    </main>
  );
}
