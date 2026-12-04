// Wave 2 master-data seed (plan 7.3 items 4 and 6): a small, read-only .xlsx reader built on node:zlib only (no new dependency).
// It reads text and cached values; it never evaluates a formula, never follows a link, never writes anything.
// Fail closed: every limit and every suspicious part of the file is an XlsxError that names the sheet and cell, never the cell's value.
// Limits: file 10 MB, uncompressed zip 50 MB (central-directory sizes are checked before anything is inflated, and the real
// inflated size must match), 20 sheets, 20,000 rows per sheet, 50 columns, 10,000 characters per cell, 500,000 cells in total.
// Refused by content, not only by extension: macros (vbaProject.bin, macro-enabled content type), external links, embedded
// objects and ActiveX, encrypted or zip64 archives, XML with a DOCTYPE or ENTITY declaration, formula cells with no cached value
// or an error value or an external reference. Hyperlink relationships are tolerated (they are never followed).
import fs from "node:fs";
import zlib from "node:zlib";

export const XLSX_LIMITS = {
  fileBytes: 10 * 1024 * 1024,
  uncompressedBytes: 50 * 1024 * 1024,
  entries: 2000,
  sheets: 20,
  rows: 20_000,
  cols: 50,
  cellChars: 10_000,
  cells: 500_000
} as const;

export class XlsxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "XlsxError";
  }
}

export type SheetData = {
  name: string;
  /** rows[r][c], zero-based; holes are empty cells. */
  rows: Array<Array<string | undefined>>;
  formulaCells: number;
};
export type WorkbookData = { sheets: SheetData[]; formulaCells: number };

type ZipEntry = { name: string; method: number; compSize: number; size: number; offset: number };

function readZipDirectory(buf: Buffer): ZipEntry[] {
  const minEocd = 22;
  let eocd = -1;
  for (let i = buf.length - minEocd; i >= Math.max(0, buf.length - minEocd - 65535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new XlsxError("not a zip file (no end-of-central-directory record)");
  const count = buf.readUInt16LE(eocd + 10);
  const cdSize = buf.readUInt32LE(eocd + 12);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new XlsxError("zip64 archives are not accepted");
  if (count > XLSX_LIMITS.entries) throw new XlsxError(`too many entries in the archive (limit ${XLSX_LIMITS.entries})`);
  if (cdOffset + cdSize > buf.length) throw new XlsxError("corrupt zip central directory");
  const entries: ZipEntry[] = [];
  const seenNames = new Set<string>();
  let p = cdOffset;
  let total = 0;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new XlsxError("corrupt zip central directory entry");
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const offset = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    if (flags & 1) throw new XlsxError("encrypted entries are not accepted");
    if (method !== 0 && method !== 8) throw new XlsxError("unsupported compression method");
    if (compSize === 0xffffffff || size === 0xffffffff) throw new XlsxError("zip64 entries are not accepted");
    if (/(^|\/)\.\.(\/|$)|^\/|\\/.test(name)) throw new XlsxError("unsafe entry name");
    // Scout F5: two entries with one name (Office ignores case) let a reader and a checker see different parts.
    if (seenNames.has(name.toLowerCase())) throw new XlsxError("the archive has two entries with the same name");
    seenNames.add(name.toLowerCase());
    total += size;
    if (total > XLSX_LIMITS.uncompressedBytes) throw new XlsxError(`uncompressed size over ${XLSX_LIMITS.uncompressedBytes / 1024 / 1024} MB`);
    entries.push({ name, method, compSize, size, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function inflateEntry(buf: Buffer, entry: ZipEntry): Buffer {
  const o = entry.offset;
  if (o + 30 > buf.length || buf.readUInt32LE(o) !== 0x04034b50) throw new XlsxError("corrupt zip local header");
  const start = o + 30 + buf.readUInt16LE(o + 26) + buf.readUInt16LE(o + 28);
  if (start + entry.compSize > buf.length) throw new XlsxError("corrupt zip entry size");
  const raw = buf.subarray(start, start + entry.compSize);
  if (entry.method === 0) {
    if (raw.length !== entry.size) throw new XlsxError("zip entry size mismatch");
    return raw;
  }
  let out: Buffer;
  try {
    out = zlib.inflateRawSync(raw, { maxOutputLength: entry.size });
  } catch {
    throw new XlsxError("zip entry does not inflate to its declared size");
  }
  if (out.length !== entry.size) throw new XlsxError("zip entry size mismatch");
  return out;
}

const decodeEntities = (s: string) =>
  s.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_m, e: string) => {
    if (e === "amp") return "&";
    if (e === "lt") return "<";
    if (e === "gt") return ">";
    if (e === "quot") return '"';
    if (e === "apos") return "'";
    const code = e[1] === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
  });

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  // Both quote styles are XML: Id="x" and Id='x' (Sentinel SF2: a single-quoted TargetMode='External' used to be missed).
  for (const m of tag.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) out[m[1]] = decodeEntities(m[2] ?? m[3] ?? "");
  return out;
}

function xmlText(buf: Buffer, label: string): string {
  const text = buf.toString("utf8");
  if (/<!DOCTYPE|<!ENTITY/i.test(text)) throw new XlsxError(`${label}: DOCTYPE or ENTITY declarations are not accepted`);
  return text;
}

/** The text of a shared-string or inline-string item: every <t> run (rich text is flattened), phonetic runs dropped. */
function itemText(inner: string): string {
  const noPhonetic = inner.replace(/<rPh\b[\s\S]*?<\/rPh>/g, "");
  let out = "";
  for (const m of noPhonetic.matchAll(/<t\b[^>]*?(?:\/>|>([\s\S]*?)<\/t>)/g)) out += decodeEntities(m[1] ?? "");
  return out;
}

function colIndex(letters: string): number {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

// Parts that carry code, a data connection or an outside link. Matched by name here and by content type and relationship type below.
// Scout F5: Excel 4 macro sheets, dialog sheets, connections.xml, customUI and the VBA signature are refused as well as vbaProject.bin.
const REFUSED_PARTS = /(^|\/)vbaProject(Signature(Agile|V3)?)?\.bin$|(^|\/)vbaData\.xml$|^xl\/(externalLinks|embeddings|activeX|macrosheets|dialogsheets)\/|^xl\/connections\.xml$|^customUI\/|oleObject/i;
const REFUSED_CONTENT_TYPES = /macroEnabled|macrosheet\+xml|dialogsheet\+xml|spreadsheetml\.connections\+xml|vbaProject|ui\.customUI|customUI/i;
const REFUSED_REL_TYPES = /\/(xlMacrosheet|xlIntlMacrosheet|dialogsheet|connections|vbaProject|vbaProjectSignature|ui\/extensibility)$/i;

const cellName = (sheet: string, ref: string) => `${sheet}!${ref}`;

export function readXlsxBuffer(buf: Buffer): WorkbookData {
  if (buf.length > XLSX_LIMITS.fileBytes) throw new XlsxError(`file is larger than ${XLSX_LIMITS.fileBytes / 1024 / 1024} MB`);
  const entries = readZipDirectory(buf);
  const byName = new Map(entries.map((e) => [e.name, e]));
  for (const e of entries) {
    if (REFUSED_PARTS.test(e.name)) throw new XlsxError("workbook contains macros, macro sheets, data connections, custom UI, external links or embedded objects");
  }
  const read = (name: string) => {
    const e = byName.get(name);
    return e ? inflateEntry(buf, e) : null;
  };
  const types = read("[Content_Types].xml");
  if (!types) throw new XlsxError("not an xlsx workbook ([Content_Types].xml is missing)");
  const typesXml = xmlText(types, "[Content_Types].xml");
  if (REFUSED_CONTENT_TYPES.test(typesXml)) throw new XlsxError("macro-enabled workbooks, macro sheets, data connections and custom UI are not accepted");
  if (!/spreadsheetml\.sheet\.main\+xml/.test(typesXml)) throw new XlsxError("not an xlsx workbook");

  // External relationships (other than hyperlinks, which are never followed) are refused.
  for (const e of entries) {
    if (!/\.rels$/i.test(e.name)) continue;
    const rels = xmlText(inflateEntry(buf, e), e.name);
    for (const m of rels.matchAll(/<Relationship\b[^>]*>/g)) {
      const a = attrs(m[0]);
      if (REFUSED_REL_TYPES.test(a.Type ?? "")) throw new XlsxError("workbook has a macro, data connection or custom UI relationship");
      if (/^external$/i.test(a.TargetMode ?? "") && !/\/hyperlink$/i.test(a.Type ?? "")) throw new XlsxError("workbook has an external relationship");
    }
  }

  const workbook = read("xl/workbook.xml");
  const wbRels = read("xl/_rels/workbook.xml.rels");
  if (!workbook || !wbRels) throw new XlsxError("workbook.xml or its relationships are missing");
  const targets = new Map<string, string>();
  for (const m of xmlText(wbRels, "workbook.xml.rels").matchAll(/<Relationship\b[^>]*>/g)) {
    const a = attrs(m[0]);
    if (a.Id && a.Target) targets.set(a.Id, a.Target.startsWith("/") ? a.Target.slice(1) : `xl/${a.Target}`);
  }
  const sheetRefs: Array<{ name: string; path: string }> = [];
  for (const m of xmlText(workbook, "workbook.xml").matchAll(/<sheet\b[^>]*>/g)) {
    const a = attrs(m[0]);
    const path = targets.get(a["r:id"] ?? "");
    if (!a.name || !path) throw new XlsxError("a sheet in workbook.xml has no name or target");
    sheetRefs.push({ name: a.name, path });
  }
  if (sheetRefs.length > XLSX_LIMITS.sheets) throw new XlsxError(`more than ${XLSX_LIMITS.sheets} sheets`);

  const shared: string[] = [];
  const sst = read("xl/sharedStrings.xml");
  if (sst) {
    for (const m of xmlText(sst, "sharedStrings.xml").matchAll(/<si\b[^>]*?(?:\/>|>([\s\S]*?)<\/si>)/g)) {
      const text = itemText(m[1] ?? "");
      if ([...text].length > XLSX_LIMITS.cellChars) throw new XlsxError(`a shared string is longer than ${XLSX_LIMITS.cellChars} characters`);
      shared.push(text);
    }
  }

  let totalCells = 0;
  let totalFormulas = 0;
  const sheets: SheetData[] = [];
  for (const ref of sheetRefs) {
    const raw = read(ref.path);
    if (!raw) throw new XlsxError(`sheet ${ref.name}: its XML part is missing`);
    const xml = xmlText(raw, `sheet ${ref.name}`);
    const rows: Array<Array<string | undefined>> = [];
    let formulaCells = 0;
    let rowCursor = -1;
    for (const rm of xml.matchAll(/<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g)) {
      const ra = attrs(rm[1]);
      rowCursor = ra.r ? Number(ra.r) - 1 : rowCursor + 1;
      if (!Number.isInteger(rowCursor) || rowCursor < 0) throw new XlsxError(`sheet ${ref.name}: bad row number`);
      if (rowCursor >= XLSX_LIMITS.rows) throw new XlsxError(`sheet ${ref.name}: more than ${XLSX_LIMITS.rows} rows`);
      let colCursor = -1;
      for (const cm of (rm[2] ?? "").matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const ca = attrs(cm[1]);
        const refMatch = /^([A-Z]{1,3})(\d+)$/.exec(ca.r ?? "");
        colCursor = refMatch ? colIndex(refMatch[1]) : colCursor + 1;
        const where = cellName(ref.name, ca.r ?? `row ${rowCursor + 1}`);
        if (colCursor >= XLSX_LIMITS.cols) throw new XlsxError(`${where}: more than ${XLSX_LIMITS.cols} columns`);
        const inner = cm[2] ?? "";
        const f = /<f\b[^>]*?(?:\/>|>([\s\S]*?)<\/f>)/.exec(inner);
        const v = /<v\b[^>]*?>([\s\S]*?)<\/v>/.exec(inner);
        const type = ca.t ?? "n";
        if (f) {
          formulaCells += 1;
          if (/^\s*\[\d+\]/.test(decodeEntities(f[1] ?? ""))) throw new XlsxError(`${where}: formula refers to an external workbook`);
        }
        if (type === "e") throw new XlsxError(`${where}: cell holds an error value`);
        let value: string | undefined;
        if (type === "inlineStr") {
          const is = /<is\b[^>]*?>([\s\S]*?)<\/is>/.exec(inner);
          value = is ? itemText(is[1]) : undefined;
        } else if (v && v[1] !== "") {
          if (type === "s") {
            const idx = Number(v[1]);
            if (!Number.isInteger(idx) || idx < 0 || idx >= shared.length) throw new XlsxError(`${where}: shared string index out of range`);
            value = shared[idx];
          } else if (type === "b") {
            value = v[1] === "1" ? "TRUE" : "FALSE";
          } else {
            value = decodeEntities(v[1]);
          }
        }
        if (f && value === undefined) throw new XlsxError(`${where}: formula has no cached value`);
        if (value === undefined || value === "") continue;
        if ([...value].length > XLSX_LIMITS.cellChars) throw new XlsxError(`${where}: cell is longer than ${XLSX_LIMITS.cellChars} characters`);
        totalCells += 1;
        if (totalCells > XLSX_LIMITS.cells) throw new XlsxError(`more than ${XLSX_LIMITS.cells} cells in the workbook`);
        (rows[rowCursor] ??= [])[colCursor] = value;
      }
    }
    totalFormulas += formulaCells;
    sheets.push({ name: ref.name, rows, formulaCells });
  }
  return { sheets, formulaCells: totalFormulas };
}

/** Read an .xlsx from disk. Extension first, then size, then content (the same checks as readXlsxBuffer). */
export function readXlsxFile(filePath: string): WorkbookData {
  if (!/\.xlsx$/i.test(filePath)) throw new XlsxError("only .xlsx files are accepted (not .xlsm, .xls or .xlsb)");
  const size = fs.statSync(filePath).size;
  if (size > XLSX_LIMITS.fileBytes) throw new XlsxError(`file is larger than ${XLSX_LIMITS.fileBytes / 1024 / 1024} MB`);
  return readXlsxBuffer(fs.readFileSync(filePath));
}
