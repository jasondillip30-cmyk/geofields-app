"use client";

// Wave 2: read-only screen for imported historical drilling summaries. No add, edit or delete controls: rows change only through the
// audited re-import replace. Filters by project and work date; pages with "Load more" (keyset cursor from the API).
import { useCallback, useEffect, useState } from "react";

import { AccessGate } from "@/components/layout/access-gate";
import { Card } from "@/components/ui/card";
import { DataTable } from "@/components/ui/table";

interface SummaryRow {
  id: string;
  workDate: string;
  project: { id: string; name: string };
  rig: { id: string; rigCode: string } | null;
  holeNumber: string | null;
  plodRef: string | null;
  areaLocation: string | null;
  fromMeter: string | null;
  toMeter: string | null;
  metres: string | null;
  workHours: string | null;
  packMoveSet: string | null;
  /** Present only when the cost toggle allows this role (dec4 §1). */
  billableAmount?: string | null;
  billableBasis?: string | null;
}

interface Payload {
  costsVisible?: boolean;
  data: SummaryRow[];
  total: number;
  filterOptions: { projects: Array<{ id: string; name: string }> };
  paging: { nextCursor: string | null; hasMore: boolean };
}

const PAGE_SIZE = 50;

export default function DrillingSummariesPage() {
  const [filters, setFilters] = useState({ projectId: "all", from: "", to: "" });
  const [rows, setRows] = useState<SummaryRow[]>([]);
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>([]);
  const [total, setTotal] = useState(0);
  const [costsVisible, setCostsVisible] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(
    async (cursor: string | null) => {
      setLoading(true);
      setError(null);
      try {
        const search = new URLSearchParams({ limit: String(PAGE_SIZE) });
        if (filters.projectId !== "all") search.set("projectId", filters.projectId);
        if (filters.from) search.set("from", filters.from);
        if (filters.to) search.set("to", filters.to);
        if (cursor) search.set("cursor", cursor);
        const response = await fetch(`/api/drilling-summaries?${search.toString()}`, { cache: "no-store" });
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as { message?: string } | null;
          setError(body?.message || "Could not load drilling summaries.");
          if (!cursor) setRows([]);
          setNextCursor(null);
          return;
        }
        const payload = (await response.json()) as Payload;
        setRows((current) => (cursor ? [...current, ...payload.data] : payload.data));
        setCostsVisible(payload.costsVisible === true);
        setProjects(payload.filterOptions.projects);
        setTotal(payload.total);
        setNextCursor(payload.paging.nextCursor);
      } catch {
        setError("Could not load drilling summaries.");
      } finally {
        setLoading(false);
      }
    },
    [filters]
  );

  useEffect(() => {
    void load(null);
  }, [load]);

  return (
    <AccessGate denyBehavior="redirect" permission="drilling:view">
      <div className="gf-page-stack">
        <Card title="Drilling Summaries" subtitle="Imported historical daily drilling summaries. Read only: corrections come through a re-import with Admin sign-off.">
          <div className="grid gap-3 md:grid-cols-3">
            <label className="text-sm text-ink-700">
              <span className="mb-1 block">Project</span>
              <select
                value={filters.projectId}
                onChange={(event) => setFilters((current) => ({ ...current, projectId: event.target.value }))}
                className="w-full rounded-lg border border-slate-200 px-3 py-2"
              >
                <option value="all">All projects</option>
                {projects.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </label>
            <DateInput label="From" value={filters.from} onChange={(value) => setFilters((current) => ({ ...current, from: value }))} />
            <DateInput label="To" value={filters.to} onChange={(value) => setFilters((current) => ({ ...current, to: value }))} />
          </div>
        </Card>

        <Card title={`Summaries (${total})`}>
          {error ? <p className="text-sm text-red-700">{error}</p> : null}
          {loading && rows.length === 0 ? (
            <p className="text-sm text-ink-600">Loading drilling summaries...</p>
          ) : rows.length === 0 ? (
            <p className="text-sm text-ink-600">No drilling summaries for the selected filters.</p>
          ) : (
            <DataTable
              compact
              columns={["Date", "Project", "Rig", "Hole", "Plod", "Area", "From (m)", "To (m)", "Metres", "Hours", "Pack/move", ...(costsVisible ? ["Billable (USD)", "Basis"] : [])]}
              rows={rows.map((row) => [
                row.workDate,
                row.project.name,
                row.rig?.rigCode ?? "",
                row.holeNumber ?? "",
                row.plodRef ?? "",
                row.areaLocation ?? "",
                row.fromMeter ?? "",
                row.toMeter ?? "",
                row.metres ?? "",
                row.workHours ?? "",
                row.packMoveSet ?? "",
                ...(costsVisible ? [row.billableAmount ?? "", row.billableBasis ?? "Not priced"] : [])
              ])}
            />
          )}
          {nextCursor ? (
            <div className="mt-3">
              <button
                type="button"
                disabled={loading}
                onClick={() => void load(nextCursor)}
                className="rounded-lg border border-slate-200 px-3 py-2 text-sm text-ink-700 disabled:opacity-50"
              >
                {loading ? "Loading..." : "Load more"}
              </button>
            </div>
          ) : null}
        </Card>
      </div>
    </AccessGate>
  );
}

function DateInput({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <label className="text-sm text-ink-700">
      <span className="mb-1 block">{label}</span>
      <input type="date" value={value} onChange={(event) => onChange(event.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2" />
    </label>
  );
}
