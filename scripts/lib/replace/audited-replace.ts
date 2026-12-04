// Wave 2, spec dec4 §3 (Q3 reversed): corrected values on re-import REPLACE the old value on the same row, through one audited path.
// Shared by every import that matches an existing row: build a per-field diff (old -> new), get an Admin sign-off on THAT diff, then write the new
// values and keep the old ones in the audit log in the same transaction. Rows in the database but absent from the file are never deleted.
//
// Tables covered now: Client, Project (master-data seed) and DrillingSummary (drilling import).
// FxRate HOOK: when feat/wave2-fxrate merges, add "FxRate" to ReplaceTable, build its corrections with fieldDiff() (match key date + pair,
// mapped field: the rate), fold them into replaceSignOff() next to the sheet sha, and write each one with recordReplace() inside the FxRate
// import transaction (after its advisory lock). No other change is needed here.
import crypto from "node:crypto";
import { recordAuditLog } from "../../../src/lib/audit";
import type { ScopedDb } from "../../../src/lib/db/scoped-prisma";
import { csvStringify, neutralizeCell } from "../seed-master/text";

export type ReplaceTable = "Client" | "Project" | "DrillingSummary";
export type FieldValue = string | null;
export type FieldChange = { field: string; old: FieldValue; new: FieldValue };
export type Correction = { row: string; table: ReplaceTable; id: string; changes: FieldChange[] };

/** Field-by-field diff of the MAPPED fields only. Values are compared as given (callers normalise numbers and dates first). */
export function fieldDiff(oldValues: Record<string, FieldValue>, newValues: Record<string, FieldValue>, fields: readonly string[]): FieldChange[] {
  const out: FieldChange[] = [];
  for (const f of fields) {
    const o = oldValues[f] ?? null;
    const n = newValues[f] ?? null;
    if (o !== n) out.push({ field: f, old: o, new: n });
  }
  return out;
}

/**
 * The sign-off code the Admin carries from the dry run to --execute. With no corrections it is the sheet code (first 12 hex of the sheet sha256),
 * as before. With corrections it also covers the diff itself (every table, id, field, old and new value), so a code signs THAT diff: if the sheet
 * or any stored value changes after the dry run, the code no longer matches and the write is refused.
 */
export function replaceSignOff(sheetSha256: string, corrections: readonly Correction[]): string {
  if (corrections.length === 0) return sheetSha256.slice(0, 12);
  const canonical = [...corrections]
    .map((c) => [c.table, c.id, c.row, c.changes.map((x) => [x.field, x.old, x.new])])
    .sort((a, b) => `${a[0]}:${a[1]}`.localeCompare(`${b[0]}:${b[1]}`));
  return crypto.createHash("sha256").update(sheetSha256).update("\u0000").update(JSON.stringify(canonical)).digest("hex").slice(0, 12);
}

export class SignOffMismatchError extends Error {
  constructor(what: string) {
    super(`${what} refused: --sign-off does not match this sheet and the current data (the sheet or a stored value changed since the dry run, or the code is wrong). Dry-run again.`);
    this.name = "SignOffMismatchError";
  }
}

/** Refuse unless the code matches the plan rebuilt inside the transaction. Corrections always need a code; a plain insert-only run keeps the old rule. */
export function assertSignOff(what: string, sheetSha256: string, corrections: readonly Correction[], given: string | null | undefined): string {
  const code = replaceSignOff(sheetSha256, corrections);
  if (given == null) {
    if (corrections.length > 0) throw new SignOffMismatchError(what);
    return code;
  }
  if (given !== code) throw new SignOffMismatchError(what);
  return code;
}

const ENTITY_TYPE: Record<ReplaceTable, string> = { Client: "client", Project: "project", DrillingSummary: "drilling-summary" };

export type ReplaceAuditContext = { module: string; batch: string; signOff: string; actor: { id: string; name: string; role: "ADMIN" } };

/**
 * The audit half of one replace: who (actor), when (createdAt), batch, table, id, and every field as old -> new. Written BEFORE the row update in the
 * same transaction (the DrillingSummary trigger checks for it). AuditLog has no edit or delete path in the app.
 */
export async function recordReplace(db: ScopedDb, ctx: ReplaceAuditContext, c: Correction) {
  return recordAuditLog({
    db, module: ctx.module, entityType: ENTITY_TYPE[c.table], entityId: c.id, action: "replace",
    description: `${ctx.actor.name} replaced ${c.changes.length} field(s) on ${c.table} ${c.id} (batch ${ctx.batch}, row ${c.row}, sign-off ${ctx.signOff}): ${c.changes.map((x) => x.field).join(", ")}.`,
    before: Object.fromEntries(c.changes.map((x) => [x.field, x.old])),
    after: { batch: ctx.batch, table: c.table, id: c.id, row: c.row, signOff: ctx.signOff, changes: c.changes },
    actor: ctx.actor
  });
}

/** stdout line for a correction: row id, table and field NAMES only (values can be customer text; they go to the private diff file). */
export const correctionLine = (c: Correction) => `REPLACE ${c.row} (${c.table}): ${c.changes.map((x) => x.field).join(", ")}`;

/** The dry-run diff as CSV (formula-neutralised), for the private off-repo file next to the sheet. */
export function renderDiffCsv(corrections: readonly Correction[], unchanged: number, notInFile: number): string {
  const rows: string[][] = [["row", "table", "id", "field", "old", "new"]];
  for (const c of corrections) for (const x of c.changes) rows.push([c.row, c.table, c.id, x.field, x.old ?? "", x.new ?? ""].map(neutralizeCell));
  rows.push([`# ${corrections.length} correction(s); ${unchanged} unchanged; ${notInFile} stored row(s) not in the file (never deleted)`, "", "", "", "", ""]);
  return csvStringify(rows);
}
