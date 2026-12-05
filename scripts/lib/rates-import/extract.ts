// Wave 2 billing M2: find rate lines and contract terms in a workbook's structure (candidates for the Admin review sheet; nothing is trusted).
// A RATE TABLE is a header row (first 12 rows) with an item column (Item code / Item / Code / Charge / Billable item), a Unit column and a Rate column
// (Rate / Unit rate / Price); optional columns read: Label / Description, Currency, Effective from, Effective to, Stage. A CONTRACT block is label/value
// pairs in the first 40 rows: Contract type, Rate per metre, Day rate, Lump sum, Estimated metres, Estimated days, Currency.
// Columns never read: pay, wage, salary, crew, cost, invoice, revenue, margin. Sheets named like those are skipped. The sheet's title block (Client,
// Job No / Project) only SUGGESTS a project; an Admin confirms it.
import { labelOf, titleBlock } from "../seed-master/extract";
import { labelKey, normalizeLabel } from "../seed-master/text";
import type { SheetData, WorkbookData } from "../seed-master/xlsx-reader";
import { parseSheetDate } from "../drilling-import/extract";
import type { RateRow } from "./types";

export const MAX_RATE_ROWS = 2_000;
const HEADER_ROWS = 12;
const CONTRACT_ROWS = 40;
const SKIP_SHEET = /pay|salar|wage|crew|expens|petty|invoice|revenue|margin|pivot|row labels/i;
const ITEM = new Set(["item code", "item", "code", "charge", "billable item", "rate item", "quote items", "quote item"]);
const LABEL = new Set(["label", "description", "item description", "name"]);
const UNIT = new Set(["unit", "uom", "unit of measure"]);
const RATE = new Set(["rate", "unit rate", "price", "unit price"]);
const CUR = new Set(["currency", "ccy"]);
const FROM = new Set(["effective from", "valid from", "from date", "start date", "effective date"]);
const TO = new Set(["effective to", "valid to", "to date", "end date", "valid until"]);
const STAGE = new Set(["stage", "stage label"]);
const CONTRACT_LABELS: Record<string, "contractType" | "ratePerM" | "dayRate" | "lumpSum" | "estMetres" | "estDays" | "currency"> = {
  "contract type": "contractType", "rate per metre": "ratePerM", "rate per meter": "ratePerM", "day rate": "dayRate", "lump sum": "lumpSum", "lump sum value": "lumpSum",
  "estimated metres": "estMetres", "estimated meters": "estMetres", "estimated days": "estDays", currency: "currency"
};

export type RateCandidate = Omit<RateRow, "row" | "project" | "client" | "action" | "status"> & { sheetKey: string; complete: boolean };
const BLANK: Omit<RateCandidate, "source" | "kind" | "sheetKey" | "complete" | "notes"> = {
  itemCode: "", label: "", unit: "", rate: "", currency: "", effectiveFrom: "", effectiveTo: "", stage: "", depthFrom: "", depthTo: "", contractType: "", ratePerM: "", dayRate: "", lumpSum: "", estMetres: "", estDays: ""
};

function rateColumns(sheet: SheetData) {
  for (let r = 0; r < Math.min(HEADER_ROWS, sheet.rows.length); r++) {
    const row = sheet.rows[r];
    if (!row) continue;
    const idx = (set: Set<string>) => row.findIndex((c) => c !== undefined && set.has(labelOf(c)));
    const cols = { header: r, item: idx(ITEM), label: idx(LABEL), unit: idx(UNIT), rate: idx(RATE), cur: idx(CUR), from: idx(FROM), to: idx(TO), stage: idx(STAGE) };
    if (cols.item >= 0 && cols.unit >= 0 && cols.rate >= 0) return cols;
  }
  return null;
}

function contractBlock(sheet: SheetData): Partial<Record<(typeof CONTRACT_LABELS)[string], string>> | null {
  const found: Partial<Record<(typeof CONTRACT_LABELS)[string], string>> = {};
  for (let r = 0; r < Math.min(CONTRACT_ROWS, sheet.rows.length); r++) {
    const row = sheet.rows[r];
    if (!row) continue;
    for (let c = 0; c < row.length; c++) {
      const text = row[c];
      if (!text) continue;
      const key = CONTRACT_LABELS[labelOf(text)];
      if (!key || found[key] !== undefined) continue;
      for (let k = c + 1; k < Math.min(row.length, c + 4); k++) if (row[k]) { found[key] = normalizeLabel(row[k] as string); break; }
    }
  }
  return found.contractType ? found : null;
}

export function extractRatesWorkbook(fileId: string, wb: WorkbookData) {
  const candidates: RateCandidate[] = [];
  const titles = new Map<string, Array<{ kind: string; value: string }>>();
  let sheetsRead = 0, sheetsSkipped = 0;
  wb.sheets.forEach((sheet, si) => {
    const sheetKey = `${fileId}#${si}`;
    if (SKIP_SHEET.test(sheet.name)) { sheetsSkipped++; return; }
    const cols = rateColumns(sheet);
    const contract = contractBlock(sheet);
    if (!cols && !contract) { sheetsSkipped++; return; }
    sheetsRead++;
    titles.set(sheetKey, [...titleBlock(sheet), { kind: "sheet", value: sheet.name }]);
    if (contract) {
      candidates.push({ ...BLANK, sheetKey, source: `${fileId}/${sheet.name}`, kind: "contract", contractType: contract.contractType ?? "", ratePerM: contract.ratePerM ?? "", dayRate: contract.dayRate ?? "", lumpSum: contract.lumpSum ?? "", estMetres: contract.estMetres ?? "", estDays: contract.estDays ?? "", currency: contract.currency ?? "", notes: "", complete: true });
    }
    if (cols) {
      for (let r = cols.header + 1; r < sheet.rows.length; r++) {
        const row = sheet.rows[r];
        if (!row) continue;
        const get = (i: number) => (i >= 0 ? normalizeLabel(row[i] ?? "") : "");
        const code = get(cols.item);
        if (!code || /^(total|grand total|sub ?total)$/i.test(code)) continue;
        const date = (i: number) => { const t = get(i); return t ? (parseSheetDate(t) ?? t) : ""; };
        const c = { ...BLANK, sheetKey, source: `${fileId}/${sheet.name}!R${r + 1}`, kind: "rate", itemCode: code, label: get(cols.label), unit: get(cols.unit), rate: get(cols.rate), currency: get(cols.cur), effectiveFrom: date(cols.from), effectiveTo: date(cols.to), stage: get(cols.stage), notes: "" };
        candidates.push({ ...c, complete: Boolean(c.unit && c.rate) });
      }
    }
  });
  return { candidates, titles, sheetsRead, sheetsSkipped };
}

/** The existing project this sheet's title block names (job / project / sheet name), or null. */
export function suggestProject(titles: Array<{ kind: string; value: string }>, projects: Array<{ name: string; clientName: string }>): { project: string; client: string } | null {
  const clientKeys = new Set(titles.filter((t) => t.kind === "client").map((t) => labelKey(t.value)));
  for (const kind of ["job", "sheet", "location"]) {
    for (const t of titles.filter((x) => x.kind === kind)) {
      let hits = projects.filter((p) => labelKey(p.name) === labelKey(t.value));
      if (hits.length > 1 && clientKeys.size > 0) hits = hits.filter((p) => clientKeys.has(labelKey(p.clientName)));
      if (hits.length === 1) return { project: hits[0].name, client: hits[0].clientName };
    }
  }
  return null;
}
