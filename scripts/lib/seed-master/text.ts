// Wave 2 master-data seed (spec next-improvements #1, plan 7.8): label normalisation, CSV and HTML helpers.
// Pure functions, no I/O. Customer data passes through here, so nothing in this file logs.

/** Trim, collapse whitespace (including NBSP and tabs), NFC. The text the Admin sees and the name that is stored. */
export function normalizeLabel(value: string): string {
  return value.normalize("NFC").replace(/[\s\u00a0\u2007\u202f]+/g, " ").trim();
}

/** Comparison key: normalised, case-insensitive. Two labels with the same key are the same name. */
export function labelKey(value: string): string {
  return normalizeLabel(value).toLocaleLowerCase("en");
}

/** Loose key (spaces, dashes, dots, underscores removed): a SUGGESTION that two names may be the same, never an auto-merge (plan 7.8). */
export function looseKey(value: string): string {
  return labelKey(value).replace(/[\s\-._]+/g, "");
}

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;
export const hasControlChars = (value: string) => CONTROL_CHARS.test(value);

/** A name is a single line of text: no control characters, no line breaks. */
export function validateName(value: string, max: number): string | null {
  if (!value) return "is empty";
  if (hasControlChars(value)) return "contains a control character or line break";
  if ([...value].length > max) return `is longer than ${max} characters`;
  return null;
}

// ---- Formula and CSV injection (plan 7.3 item 4): store the original, neutralise only on export. ----
const FORMULA_TRIGGER = /^[=+\-@\t\r]/;

/** Export: a string cell that Excel would run as a formula gets a leading apostrophe. */
export function neutralizeCell(value: string): string {
  return FORMULA_TRIGGER.test(value) ? `'${value}` : value;
}

/** Import of our own export: remove the apostrophe we added (only in front of a trigger character). */
export function restoreCell(value: string): string {
  return value.length > 1 && value[0] === "'" && FORMULA_TRIGGER.test(value[1]) ? value.slice(1) : value;
}

// ---- CSV (RFC 4180) ----
export function csvStringify(rows: string[][]): string {
  const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return rows.map((row) => row.map(cell).join(",")).join("\r\n") + "\r\n";
}

/** Parse CSV text. Tolerates a BOM, CRLF or LF, and quoted fields with commas, quotes and line breaks. Fails on an unterminated quote. */
export function csvParse(text: string): string[][] {
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let i = 0;
  const pushField = () => { row.push(field); field = ""; };
  const pushRow = () => { pushField(); rows.push(row); row = []; };
  while (i < input.length) {
    const ch = input[i];
    if (quoted) {
      if (ch === '"') {
        if (input[i + 1] === '"') { field += '"'; i += 2; continue; }
        quoted = false; i += 1; continue;
      }
      field += ch; i += 1; continue;
    }
    if (ch === '"' && field === "") { quoted = true; i += 1; continue; }
    if (ch === ",") { pushField(); i += 1; continue; }
    if (ch === "\r") { pushRow(); i += input[i + 1] === "\n" ? 2 : 1; continue; }
    if (ch === "\n") { pushRow(); i += 1; continue; }
    field += ch; i += 1;
  }
  if (quoted) throw new Error("CSV has an unterminated quoted field");
  if (field !== "" || row.length > 0) pushRow();
  return rows;
}

export function htmlEscape(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** A real calendar date, YYYY-MM-DD (rejects 2023-02-30). */
export function parseIsoDate(value: string): Date | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return date.getUTCFullYear() === Number(m[1]) && date.getUTCMonth() === Number(m[2]) - 1 && date.getUTCDate() === Number(m[3]) ? date : null;
}
