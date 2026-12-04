// Wave 2 master-data seed (plan 7.8): find client and project names in a workbook's STRUCTURE.
//   Clients  <- title-block label Company / Client / Customer (first 8 rows of a sheet).
//   Projects <- the PROJECT column (header row in the first 10 rows); title-block Job No and Area / Location and job-like sheet names
//               are WEAK candidates (the Admin must name them). Period Ending, dates and addresses are never read.
//   Rigs     <- never. No Rig, Unit or Plant label exists in these workbooks; nothing here invents one.
// Pivot or summary sheets ("Row Labels"), Codes, General Summary, formula-only COST / CONTRACT sheets and empty sheets are skipped.
// Nothing is merged automatically: names are grouped only when they are identical after normalisation (case-insensitive).
import { labelKey, normalizeLabel } from "./text";
import type { Candidate, CandidateType } from "./types";
import type { SheetData, WorkbookData } from "./xlsx-reader";

export const MAX_CANDIDATES = 500;
const TITLE_ROWS = 8;
const HEADER_ROWS = 10;

const CLIENT_LABELS = new Set(["company", "company name", "client", "client name", "customer", "customer name"]);
const JOB_LABELS = new Set(["job no", "job number", "job", "job code", "job id", "project no", "project number"]);
const LOCATION_LABELS = new Set(["area", "location", "site", "job location", "project location"]);
const PROJECT_HEADERS = new Set(["project", "project name"]);
const NOT_A_NAME = new Set(["project", "total", "grand total", "sub total", "subtotal", "n/a", "na", "nil", "none", "-", "--", "tbd", "unknown"]);
const SKIP_SHEET = /summary|pivot|^codes?$|\bcodes\b|total|petty|salar|expens|contract|\bcost\b|work.?out|^sheet\d*$|invoice|revenue|wbh|row labels/i;
const DATE_LIKE = /^\d{4}[-/]\d{1,2}[-/]\d{1,2}|^\d{1,2}[-/]\d{1,2}[-/]\d{2,4}$/;

type Raw = { type: CandidateType; name: string; source: string; kind: string; weak: boolean; location?: string; clientName?: string };

export const labelOf = (text: string) => labelKey(text).replace(/[\s:.#]+$/g, "");

export function titleBlock(sheet: SheetData) {
  const found: Array<{ kind: "client" | "job" | "location"; value: string }> = [];
  for (let r = 0; r < Math.min(TITLE_ROWS, sheet.rows.length); r++) {
    const row = sheet.rows[r];
    if (!row) continue;
    for (let c = 0; c < row.length; c++) {
      const text = row[c];
      if (!text) continue;
      let label = labelOf(text);
      let value = "";
      const inline = /^([^:]{1,30}):\s*(.+)$/.exec(normalizeLabel(text));
      if (inline) {
        label = labelOf(inline[1]);
        value = inline[2];
      } else {
        for (let k = c + 1; k < Math.min(row.length, c + 5); k++) {
          if (row[k]) { value = row[k] as string; break; }
        }
      }
      const kind = CLIENT_LABELS.has(label) ? "client" : JOB_LABELS.has(label) ? "job" : LOCATION_LABELS.has(label) ? "location" : null;
      const clean = normalizeLabel(value);
      if (kind && clean && !DATE_LIKE.test(clean) && !NOT_A_NAME.has(labelKey(clean))) found.push({ kind, value: clean });
    }
  }
  return found;
}

function projectColumn(sheet: SheetData): string[] {
  for (let r = 0; r < Math.min(HEADER_ROWS, sheet.rows.length); r++) {
    const row = sheet.rows[r];
    if (!row) continue;
    const col = row.findIndex((cell) => cell !== undefined && PROJECT_HEADERS.has(labelOf(cell)));
    if (col < 0) continue;
    const values: string[] = [];
    for (let i = r + 1; i < sheet.rows.length; i++) {
      const v = sheet.rows[i]?.[col];
      if (!v) continue;
      const clean = normalizeLabel(v);
      if (clean && !NOT_A_NAME.has(labelKey(clean)) && !DATE_LIKE.test(clean)) values.push(clean);
    }
    return values;
  }
  return [];
}

export type ExtractSummary = { candidates: Candidate[]; sheetsRead: number; sheetsSkipped: Array<{ source: string; reason: string }>; formulaCells: number };

/** Collect raw candidates from one workbook. `fileId` is the first 8 hex of the file's sha256. */
export function extractWorkbook(fileId: string, wb: WorkbookData): { raws: Raw[]; sheetsRead: number; sheetsSkipped: Array<{ source: string; reason: string }> } {
  const raws: Raw[] = [];
  const skipped: Array<{ source: string; reason: string }> = [];
  let read = 0;
  for (const sheet of wb.sheets) {
    const source = `${fileId}:${sheet.name}`;
    const hasData = sheet.rows.some((row) => row?.some((cell) => cell));
    if (!hasData) { skipped.push({ source, reason: "empty sheet" }); continue; }
    const head = sheet.rows.slice(0, HEADER_ROWS).flatMap((row) => row ?? []).map((cell) => (cell ? labelKey(cell) : ""));
    if (head.includes("row labels")) { skipped.push({ source, reason: "pivot (Row Labels)" }); continue; }
    read += 1;
    const title = titleBlock(sheet);
    const clients = [...new Set(title.filter((t) => t.kind === "client").map((t) => t.value))];
    const locations = [...new Set(title.filter((t) => t.kind === "location").map((t) => t.value))];
    const sheetClient = clients.length === 1 ? clients[0] : undefined;
    const location = locations.length === 1 ? locations[0] : undefined;
    for (const c of clients) raws.push({ type: "client", name: c, source, kind: "title:Company", weak: false });
    for (const v of title.filter((t) => t.kind === "job")) raws.push({ type: "project", name: v.value, source, kind: "title:Job", weak: true, location, clientName: sheetClient });
    for (const v of title.filter((t) => t.kind === "location")) raws.push({ type: "project", name: v.value, source, kind: "title:Location", weak: true, clientName: sheetClient });
    for (const v of projectColumn(sheet)) raws.push({ type: "project", name: v, source, kind: "column:PROJECT", weak: false, clientName: sheetClient });
    if (!SKIP_SHEET.test(sheet.name) && title.length > 0) {
      raws.push({ type: "project", name: normalizeLabel(sheet.name), source, kind: "sheet-name", weak: true, location, clientName: sheetClient });
    }
  }
  return { raws, sheetsRead: read, sheetsSkipped: skipped };
}

/** Group raw names by (type, normalised key). Never merges different keys. */
export function groupCandidates(raws: Raw[]): Candidate[] {
  const groups = new Map<string, { raws: Raw[] }>();
  for (const raw of raws) {
    const k = `${raw.type}:${labelKey(raw.name)}`;
    (groups.get(k) ?? groups.set(k, { raws: [] }).get(k)!).raws.push(raw);
  }
  if (groups.size > MAX_CANDIDATES) throw new Error(`Extract refused: ${groups.size} distinct names (limit ${MAX_CANDIDATES}). A column that long is probably not a list of projects.`);
  const out: Candidate[] = [];
  for (const [k, g] of groups) {
    const spellings = new Map<string, number>();
    for (const r of g.raws) spellings.set(r.name, (spellings.get(r.name) ?? 0) + 1);
    const ranked = [...spellings.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const clientNames = [...new Set(g.raws.map((r) => r.clientName).filter((n): n is string => Boolean(n)).map(labelKey))];
    const locations = [...new Set(g.raws.map((r) => r.location).filter((n): n is string => Boolean(n)))];
    out.push({
      type: g.raws[0].type,
      name: ranked[0][0],
      key: k.slice(k.indexOf(":") + 1),
      variants: ranked.slice(1).map(([n]) => n),
      sources: [...new Set(g.raws.map((r) => r.source))].sort(),
      kinds: [...new Set(g.raws.map((r) => r.kind))].sort(),
      weak: g.raws.every((r) => r.weak),
      ...(g.raws[0].type === "project" && locations.length === 1 ? { location: locations[0] } : {}),
      ...(g.raws[0].type === "project" && clientNames.length === 1 ? { clientKey: clientNames[0] } : {}),
      ...(g.raws[0].type === "project" && clientNames.length > 1 ? { clientConflict: true } : {})
    });
  }
  return out.sort((a, b) => (a.type === b.type ? a.key.localeCompare(b.key) : a.type === "client" ? -1 : 1));
}
