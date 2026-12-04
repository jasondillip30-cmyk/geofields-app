// Wave 2 item 3: the Admin review sheet for drilling summaries (CSV, round-trippable) and a printable HTML view.
// First line `#drilling-review-sheet,v1,<company code>`, second line the header. The Admin edits: project, client, rig, action (and may fix any value).
// Every cell is formula-neutralised on export and restored on import (same SF1 rule as the master-data sheet).
import { csvParse, csvStringify, htmlEscape, neutralizeCell, normalizeLabel, restoreCell } from "../seed-master/text";
import { suggestProject, type DrillCandidate } from "./extract";
import type { DrillRow, DrillSheet, Existing } from "./types";

export const DRILL_REVIEW_VERSION = "v1";
export const DRILL_HEADER = ["row", "source", "date", "project", "client", "rig", "hole_no", "plod_ref", "from_m", "to_m", "metres", "work_hours", "pack_move_set", "area", "action", "status", "notes"] as const;
export const MAX_DRILL_REVIEW_ROWS = 10_000;
export const MAX_DRILL_REVIEW_BYTES = 4 * 1024 * 1024;
export const DRILL_ACTIONS_HELP = "add = import this summary | skip = leave it out | hold = park it | review = not decided yet (blocks the import)";

export class DrillReviewError extends Error {
  constructor(message: string, readonly problems: string[] = []) {
    super(message);
    this.name = "DrillReviewError";
  }
}

const rowId = (n: number) => `d${String(n).padStart(4, "0")}`;
const cells = (r: DrillRow) => [r.row, r.source, r.date, r.project, r.client, r.rig, r.hole, r.plod, r.fromM, r.toM, r.metres, r.hours, r.packMove, r.area, r.action, r.status, r.notes];

/** Default actions: a complete row on a sheet whose project is known starts as `add`; a sparse row as `skip`; a row with no known project as `review`. */
export function buildDrillRows(candidates: DrillCandidate[], titles: Map<string, Array<{ kind: string; value: string }>>, existing: Existing): DrillRow[] {
  const suggestion = new Map<string, { project: string; client: string } | null>();
  for (const [key, t] of titles) suggestion.set(key, suggestProject(t, existing));
  return candidates.map((c, i) => {
    const s = suggestion.get(c.sheetKey) ?? null;
    const notes = [c.notes, s ? "" : "no existing project matched this sheet: fill the project column (create the project first with the master-data seed)"].filter(Boolean).join(" · ");
    const action = !c.date ? "review" : c.sparse ? "skip" : s ? "add" : "review";
    return {
      row: rowId(i + 1), source: c.source, date: c.date, project: s?.project ?? "", client: s?.client ?? "", rig: "", hole: c.hole, plod: c.plod, fromM: c.fromM, toM: c.toM,
      metres: c.metres, hours: c.hours, packMove: c.packMove, area: c.area, action, status: c.sparse ? "sparse" : s ? "ready" : "needs-project", notes
    };
  });
}

export function renderDrillCsv(company: string, rows: DrillRow[]): string {
  return csvStringify([["#drilling-review-sheet", DRILL_REVIEW_VERSION, company], [...DRILL_HEADER], ...rows.map((r) => cells(r).map(neutralizeCell))]);
}

export function parseDrillCsv(text: string): DrillSheet {
  const table = csvParse(text);
  const pre = table[0] ?? [];
  if (pre[0]?.trim() !== "#drilling-review-sheet" || pre[1]?.trim() !== DRILL_REVIEW_VERSION || !pre[2]?.trim()) {
    throw new DrillReviewError(`First line must be: #drilling-review-sheet,${DRILL_REVIEW_VERSION},<company code>`);
  }
  const header = (table[1] ?? []).map((h) => h.trim().toLowerCase());
  if (header.length !== DRILL_HEADER.length || header.some((h, i) => h !== DRILL_HEADER[i])) throw new DrillReviewError(`Second line must be the header: ${DRILL_HEADER.join(",")}`);
  if (table.length - 2 > MAX_DRILL_REVIEW_ROWS) throw new DrillReviewError(`More than ${MAX_DRILL_REVIEW_ROWS} rows`);
  const problems: string[] = [];
  const rows: DrillRow[] = [];
  table.slice(2).forEach((raw, i) => {
    if (raw.every((c) => c.trim() === "")) return;
    const line = i + 3;
    if (raw.length > DRILL_HEADER.length && raw.slice(DRILL_HEADER.length).some((c) => c.trim() !== "")) {
      problems.push(`line ${line}: more than ${DRILL_HEADER.length} columns`);
      return;
    }
    const get = (n: number) => restoreCell(raw[n] ?? "");
    rows.push({
      row: get(0).trim().toLowerCase(), source: get(1).trim(), date: get(2).trim(), project: normalizeLabel(get(3)), client: normalizeLabel(get(4)), rig: normalizeLabel(get(5)),
      hole: normalizeLabel(get(6)), plod: normalizeLabel(get(7)), fromM: get(8).trim(), toM: get(9).trim(), metres: get(10).trim(), hours: get(11).trim(), packMove: get(12).trim(),
      area: normalizeLabel(get(13)), action: get(14).trim().toLowerCase(), status: get(15).trim(), notes: get(16).trim()
    });
  });
  if (problems.length) throw new DrillReviewError("Review sheet has structural problems", problems);
  return { company: pre[2].trim(), rows };
}

export function renderDrillHtml(company: string, rows: DrillRow[], generatedAt: string): string {
  const head = DRILL_HEADER.map((h) => `<th>${htmlEscape(h)}</th>`).join("");
  const body = rows.map((r) => `<tr class="${htmlEscape(r.status)}">${cells(r).map((c) => `<td>${htmlEscape(c)}</td>`).join("")}</tr>`).join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Drilling review sheet - ${htmlEscape(company)}</title>
<style>body{font:14px/1.4 system-ui,sans-serif;margin:16px}h1{font-size:18px}.t{overflow-x:auto}table{border-collapse:collapse;min-width:100%}
th,td{border:1px solid #bbb;padding:4px 6px;text-align:left;vertical-align:top}th{background:#eee}tr.sparse{color:#666}tr.needs-project{background:#fff6e0}
@media print{body{margin:0}.t{overflow:visible}}</style></head><body>
<h1>Drilling summaries review sheet: ${htmlEscape(company)}</h1>
<p>Generated ${htmlEscape(generatedAt)}. Read-only view: edit the CSV, not this page. Actions: ${htmlEscape(DRILL_ACTIONS_HELP)}.</p>
<p><strong>Historical summaries only.</strong> Nothing here is billed: the billable amount is always 0, no invoice or revenue is created, and pay columns are never read.</p>
<div class="t"><table><thead><tr>${head}</tr></thead><tbody>
${body}
</tbody></table></div></body></html>
`;
}
