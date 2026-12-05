// Wave 2 billing M2: the Admin review sheet for rates and contract terms (CSV, round-trippable) and a printable HTML view.
// First line `#rates-review-sheet,v1,<company code>`, second line the header. Every cell is formula-neutralised on export and restored on import.
import { csvParse, csvStringify, htmlEscape, neutralizeCell, normalizeLabel, restoreCell } from "../seed-master/text";
import { suggestProject, type RateCandidate } from "./extract";
import type { RateRow, RateSheet } from "./types";

export const RATE_REVIEW_VERSION = "v1";
export const RATE_HEADER = ["row", "source", "kind", "project", "client", "item_code", "label", "unit", "rate", "currency", "effective_from", "effective_to", "stage", "depth_from", "depth_to", "contract_type", "rate_per_m", "day_rate", "lump_sum", "est_metres", "est_days", "action", "status", "notes"] as const;
export const MAX_RATE_REVIEW_ROWS = 2_000;
export const MAX_RATE_REVIEW_BYTES = 1024 * 1024;
export const RATE_ACTIONS_HELP = "add = import this line | skip = leave it out | hold = park it | review = not decided yet (blocks the import)";

export class RateReviewError extends Error {
  constructor(message: string, readonly problems: string[] = []) {
    super(message);
    this.name = "RateReviewError";
  }
}

const rowId = (n: number) => `r${String(n).padStart(4, "0")}`;
const cells = (r: RateRow) => [r.row, r.source, r.kind, r.project, r.client, r.itemCode, r.label, r.unit, r.rate, r.currency, r.effectiveFrom, r.effectiveTo, r.stage, r.depthFrom, r.depthTo, r.contractType, r.ratePerM, r.dayRate, r.lumpSum, r.estMetres, r.estDays, r.action, r.status, r.notes];

/** Default actions: a complete row on a sheet whose project is known starts as `add`; anything else as `review` (blocks until the Admin decides). */
export function buildRateRows(candidates: RateCandidate[], titles: Map<string, Array<{ kind: string; value: string }>>, projects: Array<{ name: string; clientName: string }>): RateRow[] {
  const suggestion = new Map<string, { project: string; client: string } | null>();
  for (const [key, t] of titles) suggestion.set(key, suggestProject(t, projects));
  return candidates.map((c, i) => {
    const s = suggestion.get(c.sheetKey) ?? null;
    const notes = [c.notes, s ? "" : "no existing project matched this sheet: fill the project column (this import never creates projects)"].filter(Boolean).join(" · ");
    const { sheetKey: _k, complete, ...rest } = c;
    return { row: rowId(i + 1), ...rest, project: s?.project ?? "", client: s?.client ?? "", action: complete && s ? "add" : "review", status: !complete ? "incomplete" : s ? "ready" : "needs-project", notes };
  });
}

export function renderRateCsv(company: string, rows: RateRow[]): string {
  return csvStringify([["#rates-review-sheet", RATE_REVIEW_VERSION, company], [...RATE_HEADER], ...rows.map((r) => cells(r).map(neutralizeCell))]);
}

export function parseRateCsv(text: string): RateSheet {
  const table = csvParse(text);
  const pre = table[0] ?? [];
  if (pre[0]?.trim() !== "#rates-review-sheet" || pre[1]?.trim() !== RATE_REVIEW_VERSION || !pre[2]?.trim()) {
    throw new RateReviewError(`First line must be: #rates-review-sheet,${RATE_REVIEW_VERSION},<company code>`);
  }
  const header = (table[1] ?? []).map((h) => h.trim().toLowerCase());
  if (header.length !== RATE_HEADER.length || header.some((h, i) => h !== RATE_HEADER[i])) throw new RateReviewError(`Second line must be the header: ${RATE_HEADER.join(",")}`);
  if (table.length - 2 > MAX_RATE_REVIEW_ROWS) throw new RateReviewError(`More than ${MAX_RATE_REVIEW_ROWS} rows`);
  const problems: string[] = [];
  const rows: RateRow[] = [];
  table.slice(2).forEach((raw, i) => {
    if (raw.every((c) => c.trim() === "")) return;
    const line = i + 3;
    if (raw.length > RATE_HEADER.length && raw.slice(RATE_HEADER.length).some((c) => c.trim() !== "")) {
      problems.push(`line ${line}: more than ${RATE_HEADER.length} columns`);
      return;
    }
    const get = (n: number) => restoreCell(raw[n] ?? "");
    const t = (n: number) => get(n).trim();
    const l = (n: number) => normalizeLabel(get(n));
    rows.push({
      row: t(0).toLowerCase(), source: t(1), kind: t(2).toLowerCase(), project: l(3), client: l(4), itemCode: t(5), label: l(6), unit: l(7), rate: t(8), currency: t(9), effectiveFrom: t(10), effectiveTo: t(11),
      stage: l(12), depthFrom: t(13), depthTo: t(14), contractType: l(15), ratePerM: t(16), dayRate: t(17), lumpSum: t(18), estMetres: t(19), estDays: t(20), action: t(21).toLowerCase(), status: t(22), notes: t(23)
    });
  });
  if (problems.length) throw new RateReviewError("Review sheet has structural problems", problems);
  return { company: pre[2].trim(), rows };
}

export function renderRateHtml(company: string, rows: RateRow[], generatedAt: string): string {
  const head = RATE_HEADER.map((h) => `<th>${htmlEscape(h)}</th>`).join("");
  const body = rows.map((r) => `<tr class="${htmlEscape(r.status)}">${cells(r).map((c) => `<td>${htmlEscape(c)}</td>`).join("")}</tr>`).join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Rates review sheet - ${htmlEscape(company)}</title>
<style>body{font:14px/1.4 system-ui,sans-serif;margin:16px}h1{font-size:18px}.t{overflow-x:auto}table{border-collapse:collapse;min-width:100%}
th,td{border:1px solid #bbb;padding:4px 6px;text-align:left;vertical-align:top}th{background:#eee}tr.incomplete{color:#666}tr.needs-project{background:#fff6e0}
@media print{body{margin:0}.t{overflow:visible}}</style></head><body>
<h1>Project rates and contract terms review sheet: ${htmlEscape(company)}</h1>
<p>Generated ${htmlEscape(generatedAt)}. Read-only view: edit the CSV, not this page. Actions: ${htmlEscape(RATE_ACTIONS_HELP)}.</p>
<p><strong>Insert-only.</strong> Existing projects only (none is created). Stored rate lines and contract terms are never overwritten here. Contract terms are set only on a project whose terms are still empty. No invoice or subscription is created, and pay columns are never read.</p>
<div class="t"><table><thead><tr>${head}</tr></thead><tbody>
${body}
</tbody></table></div></body></html>
`;
}
