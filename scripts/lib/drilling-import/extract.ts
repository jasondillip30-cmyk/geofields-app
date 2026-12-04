// Wave 2 item 3 (staff-batch-plan 7.7): find drilling-summary ROWS in a workbook's structure.
// A sheet qualifies when a header row (first 12 rows) has a date column (Quote Items / Date) and at least two of: Hole No, Plod No, From, To,
// HRS, depth-band columns. The columns read are only: date, hole, plod, from, to, hours, pack-move-set and the depth bands (metres = band sum, else
// To minus From). Pay, rate, crew, salary, wage, cost, invoice and revenue columns are NEVER read, and no billing amount is taken (billableAmount is
// stored as 0). The sheet's title block (Company/Client, Job No, Area/Location) only SUGGESTS a project and a client; an Admin confirms them.
// Dates: ISO text, "12 Mar 2021"-style text, Excel serial numbers, and day-first slash dates (01/02/2021 = 1 Feb 2021; Jason, Dec 4). A d/m/y that does not exist is refused.
import { labelOf, titleBlock } from "../seed-master/extract";
import { labelKey, normalizeLabel } from "../seed-master/text";
import type { SheetData, WorkbookData } from "../seed-master/xlsx-reader";
import type { DrillRow, Existing } from "./types";

export const MAX_DRILL_ROWS = 10_000;
const HEADER_ROWS = 12;
const HOLE = new Set(["hole no", "hole number", "hole id", "hole", "hole no."]);
const PLOD = new Set(["plod no", "plod number", "plod", "plod ref", "report no"]);
const DATE = new Set(["quote items", "quote item", "date", "work date", "drill date", "shift date"]);
const FROM = new Set(["from", "from m", "from depth", "depth from"]);
const TO = new Set(["to", "to m", "to depth", "depth to"]);
const HOURS = new Set(["hrs", "hours", "hrs worked", "work hours"]);
const PACK = new Set(["pack move set", "pack move set up", "pack move", "move set"]);
const BAND = /^(\d+(?:\.\d+)?)\s*(?:-|–|to)\s*(\d+(?:\.\d+)?)\s*m?$|^(\d+(?:\.\d+)?)\s*\+\s*m?$/i;
const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

type Cols = { header: number; date: number; hole: number; plod: number; from: number; to: number; hours: number; pack: number; bands: number[] };

export type DrillCandidate = Omit<DrillRow, "row" | "project" | "client" | "rig" | "action" | "status"> & { sheetKey: string; sparse: boolean };

function findColumns(sheet: SheetData): Cols | null {
  for (let r = 0; r < Math.min(HEADER_ROWS, sheet.rows.length); r++) {
    const row = sheet.rows[r];
    if (!row) continue;
    const idx = (set: Set<string>) => row.findIndex((c) => c !== undefined && set.has(labelOf(c)));
    const cols: Cols = {
      header: r, date: idx(DATE), hole: idx(HOLE), plod: idx(PLOD), from: idx(FROM), to: idx(TO), hours: idx(HOURS), pack: idx(PACK),
      bands: row.flatMap((c, i) => (c !== undefined && BAND.test(normalizeLabel(c)) ? [i] : []))
    };
    const signals = [cols.hole, cols.plod, cols.from, cols.to, cols.hours].filter((i) => i >= 0).length + (cols.bands.length > 0 ? 1 : 0);
    if (cols.date >= 0 && signals >= 2) return cols;
  }
  return null;
}

/** ISO date from a cell, or null. Excel serials: days since 1899-12-30 (valid 1990 to 2100). */
export function parseSheetDate(text: string | undefined): string | null {
  const t = normalizeLabel(text ?? "");
  if (!t) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(t);
  const ymd = iso ? [Number(iso[1]), Number(iso[2]), Number(iso[3])] : null;
  let y: number, m: number, d: number;
  if (ymd) [y, m, d] = ymd;
  else if (/^\d{5}(?:\.\d+)?$/.test(t) && Number(t) >= 32874 && Number(t) <= 73415) {
    const dt = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(t)) * 86_400_000);
    [y, m, d] = [dt.getUTCFullYear(), dt.getUTCMonth() + 1, dt.getUTCDate()];
  } else {
    const slash = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(t);
    const named = /^(\d{1,2})[ -]([A-Za-z]{3})[a-z]*[ ,-]*(\d{4})$/.exec(t);
    const mi = named ? MONTHS.indexOf(named[2].toLowerCase()) : -1;
    if (slash) {
      // Day-first (Jason, Dec 4): 01/02/2021 is 1 February. Two-digit years are 20xx, same as D-Mon-YY.
      const year = slash[3].length === 2 ? 2000 + Number(slash[3]) : Number(slash[3]);
      [y, m, d] = [year, Number(slash[2]), Number(slash[1])];
    } else if (named && mi >= 0) {
      [y, m, d] = [Number(named[3]), mi + 1, Number(named[1])];
    } else return null;
  }
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

const SLASH_DATE = /^\d{1,2}\/\d{1,2}\/\d{2,4}$/;
const num = (text: string | undefined): number | null => {
  const t = (text ?? "").replace(/[\s,]/g, "");
  return /^-?\d+(?:\.\d+)?$/.test(t) ? Number(t) : null;
};
const fmt = (n: number) => (Math.round(n * 100) / 100).toFixed(2);

export function extractDrillingWorkbook(fileId: string, wb: WorkbookData): { candidates: DrillCandidate[]; sheetsRead: number; sheetsSkipped: number; titles: Map<string, Array<{ kind: string; value: string }>> } {
  const candidates: DrillCandidate[] = [];
  const titles = new Map<string, Array<{ kind: string; value: string }>>();
  let sheetsRead = 0;
  let sheetsSkipped = 0;
  for (const sheet of wb.sheets) {
    const cols = findColumns(sheet);
    if (!cols) { sheetsSkipped++; continue; }
    sheetsRead++;
    const sheetKey = `${fileId}:${sheet.name}`;
    const title = titleBlock(sheet);
    titles.set(sheetKey, [...title, { kind: "sheet", value: normalizeLabel(sheet.name) }]);
    const area = title.find((t) => t.kind === "location")?.value ?? "";
    for (let r = cols.header + 1; r < sheet.rows.length; r++) {
      const row = sheet.rows[r] ?? [];
      const cell = (i: number) => (i >= 0 ? normalizeLabel(row[i] ?? "") : "");
      const dateText = cell(cols.date);
      const date = parseSheetDate(dateText);
      const notes: string[] = [];
      if (!date) {
        if (!dateText || !SLASH_DATE.test(dateText)) continue; // not a data row (blank, label, total)
        notes.push("date is not a real day/month/year date: type it as YYYY-MM-DD");
      }
      const from = num(cell(cols.from));
      const to = num(cell(cols.to));
      let bandSum: number | null = null;
      for (const i of cols.bands) {
        const v = num(cell(i));
        if (v !== null && v > 0) bandSum = (bandSum ?? 0) + v;
      }
      let metres: number | null = bandSum;
      if (metres === null && from !== null && to !== null && to >= from) metres = to - from;
      else if (metres !== null && from !== null && to !== null && Math.abs(to - from - metres) > 0.01) notes.push("the depth bands and To minus From disagree: check the metres");
      for (const [label, col, v] of [["From", cols.from, from], ["To", cols.to, to], ["HRS", cols.hours, num(cell(cols.hours))], ["Pack move set", cols.pack, num(cell(cols.pack))]] as const) {
        if (col >= 0 && cell(col) && v === null) notes.push(`${label} is not a number and was ignored`);
      }
      const hours = num(cell(cols.hours));
      const pack = num(cell(cols.pack));
      const hole = cell(cols.hole);
      const plod = cell(cols.plod);
      const hasData = hole || plod || from !== null || to !== null || metres !== null || hours !== null || pack !== null;
      if (!hasData) continue;
      const sparse = !date || !(hole || metres !== null || (from !== null && to !== null));
      if (sparse && date) notes.push("sparse row (no hole and no metres): skipped by default, set action to add to keep it");
      candidates.push({
        sheetKey, source: `${sheetKey}#r${r + 1}`, date: date ?? "", hole, plod, fromM: from === null ? "" : fmt(from), toM: to === null ? "" : fmt(to),
        metres: metres === null ? "" : fmt(metres), hours: hours === null ? "" : fmt(hours), packMove: pack === null ? "" : fmt(pack), area,
        notes: notes.join(" · "), sparse
      });
      if (candidates.length > MAX_DRILL_ROWS) throw new Error(`More than ${MAX_DRILL_ROWS} drilling rows: split the workbook.`);
    }
  }
  return { candidates, sheetsRead, sheetsSkipped, titles };
}

/** Suggest the existing project (and its client) for a sheet from title Job No, the sheet name, then Area/Location: only an exact name match, only when unique. */
export function suggestProject(titles: Array<{ kind: string; value: string }>, existing: Existing): { project: string; client: string } | null {
  const clientKeys = new Set(titles.filter((t) => t.kind === "client").map((t) => labelKey(t.value)));
  for (const kind of ["job", "sheet", "location"]) {
    for (const t of titles.filter((x) => x.kind === kind)) {
      let hits = existing.projects.filter((p) => labelKey(p.name) === labelKey(t.value));
      if (hits.length > 1 && clientKeys.size > 0) hits = hits.filter((p) => clientKeys.has(labelKey(p.clientName)));
      if (hits.length === 1) return { project: hits[0].name, client: hits[0].clientName };
    }
  }
  return null;
}
