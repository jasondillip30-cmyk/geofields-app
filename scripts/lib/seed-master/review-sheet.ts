// Wave 2 master-data seed: the Admin review sheet (CSV, round-trippable) and a printable HTML view of the same rows.
// The CSV is the only input to an import. First line: `#review-sheet,v1,<company code>`. Second line: the header below.
// Columns the Admin edits: final_name, action, client, location, start_date, end_date. The rest is context.
import { csvParse, csvStringify, htmlEscape, labelKey, looseKey, neutralizeCell, normalizeLabel, restoreCell } from "./text";
import type { Candidate, Existing, ParsedSheet, SheetRow } from "./types";

export const REVIEW_VERSION = "v1";
export const REVIEW_HEADER = ["row", "type", "suggested_name", "final_name", "action", "client", "location", "start_date", "end_date", "status", "sources", "notes"] as const;
export const MAX_REVIEW_ROWS = 2000;
export const MAX_REVIEW_BYTES = 1024 * 1024;
export const ACTIONS_HELP = "add = create it | skip = leave it out | hold = park it (nothing is created, it stays on the sheet) | merge:<row> = same as that add row, create nothing | review = not decided yet (blocks the import)";

export class ReviewSheetError extends Error {
  constructor(message: string, readonly problems: string[] = []) {
    super(message);
    this.name = "ReviewSheetError";
  }
}

const rowId = (prefix: "c" | "p", n: number) => `${prefix}${String(n).padStart(2, "0")}`;

/** Build the sheet rows from extracted candidates. Rigs are never produced. */
export function buildReviewRows(candidates: Candidate[], existing: Existing): SheetRow[] {
  const existingClients = new Map(existing.clients.map((c) => [labelKey(c.name), c]));
  const clientRowByKey = new Map<string, string>();
  const rows: SheetRow[] = [];
  let ci = 0;
  let pi = 0;
  for (const cand of candidates.filter((c) => c.type === "client")) {
    const id = rowId("c", ++ci);
    clientRowByKey.set(cand.key, id);
    const match = existingClients.get(cand.key);
    rows.push({
      row: id, type: "client", suggestedName: cand.name, finalName: "", client: "", location: "", startDate: "", endDate: "",
      action: match ? "skip" : "review",
      status: match ? "exists" : "new",
      sources: cand.sources.join("; "),
      notes: [match ? "already in this company: nothing to create" : "", cand.variants.length ? `also spelled: ${cand.variants.join(" | ")}` : ""].filter(Boolean).join(" · ")
    });
  }
  const existingProjectKeys = new Set(existing.projects.map((p) => labelKey(p.name)));
  const clientLoose = candidates.filter((c) => c.type === "client").map((c) => ({ key: c.key, loose: looseKey(c.name), name: c.name }));
  for (const cand of candidates.filter((c) => c.type === "project")) {
    const id = rowId("p", ++pi);
    const clientRow = cand.clientKey ? clientRowByKey.get(cand.clientKey) ?? "" : "";
    const clientExisting = cand.clientKey ? existingClients.get(cand.clientKey) : undefined;
    const exists = !cand.weak && existingProjectKeys.has(cand.key);
    const notes: string[] = [];
    if (exists) notes.push("a project with this name already exists in this company (the import checks it per client)");
    if (cand.weak) notes.push(`weak guess from ${cand.kinds.join(", ")}: give it a real project name or skip it`);
    if (cand.clientConflict) notes.push("the sheets name more than one client for this: pick the client");
    if (!cand.clientKey && !cand.clientConflict) notes.push("no client found: fill the client column");
    if (cand.variants.length) notes.push(`also spelled: ${cand.variants.join(" | ")}`);
    const similar = clientLoose.find((c) => c.key !== cand.key && c.loose === looseKey(cand.name));
    if (similar) notes.push(`looks like the client "${similar.name}": probably not a project`);
    rows.push({
      row: id, type: "project", suggestedName: cand.name, finalName: "",
      action: exists ? "skip" : "review",
      client: clientRow || clientExisting?.name || "",
      location: cand.location ?? "", startDate: "", endDate: "",
      status: exists ? "exists" : cand.weak ? "needs-name" : "new",
      sources: cand.sources.join("; "), notes: notes.join(" · ")
    });
  }
  return rows;
}

const cells = (r: SheetRow): string[] => [r.row, r.type, r.suggestedName, r.finalName, r.action, r.client, r.location, r.startDate, r.endDate, r.status, r.sources, r.notes].map(neutralizeCell);

export function renderReviewCsv(company: string, rows: SheetRow[]): string {
  return csvStringify([["#review-sheet", REVIEW_VERSION, company], [...REVIEW_HEADER], ...rows.map(cells)]);
}

/** Parse an edited sheet. Strict about the preamble and header; returns every structural problem at once. */
export function parseReviewCsv(text: string): ParsedSheet {
  if (Buffer.byteLength(text) > MAX_REVIEW_BYTES) throw new ReviewSheetError(`Review sheet is larger than ${MAX_REVIEW_BYTES / 1024} KB`);
  let table: string[][];
  try {
    table = csvParse(text);
  } catch (e) {
    throw new ReviewSheetError(`Review sheet is not valid CSV: ${(e as Error).message}`);
  }
  const pre = table[0] ?? [];
  if (pre[0]?.trim() !== "#review-sheet" || pre[1]?.trim() !== REVIEW_VERSION || !pre[2]?.trim()) {
    throw new ReviewSheetError(`First line must be: #review-sheet,${REVIEW_VERSION},<company code>`);
  }
  const header = (table[1] ?? []).map((h) => h.trim().toLowerCase());
  if (header.length !== REVIEW_HEADER.length || header.some((h, i) => h !== REVIEW_HEADER[i])) {
    throw new ReviewSheetError(`Second line must be the header: ${REVIEW_HEADER.join(",")}`);
  }
  if (table.length - 2 > MAX_REVIEW_ROWS) throw new ReviewSheetError(`More than ${MAX_REVIEW_ROWS} rows`);
  const problems: string[] = [];
  const rows: SheetRow[] = [];
  table.slice(2).forEach((raw, i) => {
    if (raw.every((c) => c.trim() === "")) return;
    const line = i + 3;
    if (raw.length > REVIEW_HEADER.length && raw.slice(REVIEW_HEADER.length).some((c) => c.trim() !== "")) {
      problems.push(`line ${line}: more than ${REVIEW_HEADER.length} columns`);
      return;
    }
    const get = (n: number) => restoreCell(raw[n] ?? "");
    rows.push({
      row: get(0).trim().toLowerCase(), type: get(1).trim().toLowerCase(), suggestedName: normalizeLabel(get(2)), finalName: normalizeLabel(get(3)),
      action: get(4).trim().toLowerCase(), client: normalizeLabel(get(5)), location: normalizeLabel(get(6)), startDate: get(7).trim(), endDate: get(8).trim(),
      status: get(9).trim(), sources: get(10).trim(), notes: get(11).trim()
    });
  });
  if (problems.length) throw new ReviewSheetError("Review sheet has structural problems", problems);
  return { company: pre[2].trim(), rows };
}

/** A printable, read-only HTML view of the same rows (plan 7.8: a phone-friendly sheet to review). Every value is escaped, and a value that
 * a spreadsheet would run as a formula keeps the leading apostrophe the CSV gets (Sentinel SF1: the file may be opened in Excel or LibreOffice). */
export function renderReviewHtml(company: string, rows: SheetRow[], generatedAt: string): string {
  const head = REVIEW_HEADER.map((h) => `<th>${htmlEscape(h)}</th>`).join("");
  const body = rows.map((r) => `<tr class="${htmlEscape(r.status)}">${cells({ ...r }).map((c) => `<td>${htmlEscape(c)}</td>`).join("")}</tr>`).join("\n");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex"><title>Review sheet - ${htmlEscape(company)}</title>
<style>body{font:14px/1.4 system-ui,sans-serif;margin:16px}h1{font-size:18px}.t{overflow-x:auto}table{border-collapse:collapse;min-width:100%}
th,td{border:1px solid #bbb;padding:4px 6px;text-align:left;vertical-align:top}th{background:#eee}tr.exists{color:#666}tr.needs-name{background:#fff6e0}
@media print{body{margin:0}.t{overflow:visible}}</style></head><body>
<h1>Master-data review sheet: ${htmlEscape(company)}</h1>
<p>Generated ${htmlEscape(generatedAt)}. Read-only view: edit the CSV, not this page. Actions: ${htmlEscape(ACTIONS_HELP)}.</p>
<p><strong>Rigs are held.</strong> This import never creates or changes rigs. Rig rows, if you add any, stay held until a rig exists with its code, model and serial number.</p>
<div class="t"><table><thead><tr>${head}</tr></thead><tbody>
${body}
</tbody></table></div></body></html>
`;
}
