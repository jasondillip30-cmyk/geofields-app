// Wave 2 master-data seed: turn an Admin-edited review sheet into a PLAN, with every row-level problem reported at once.
// Pure (no database, no clock unless passed in). The plan has "to add", "corrections", "exists" (unchanged), "skipped", "held", "merged"; never a delete.
// Dec 4 spec §3 (Q3 reversed): an `add` row that matches an existing client (company + normalised name) or project (company + client + normalised
// name) is a CORRECTION when a mapped field differs: client name (only an explicit final_name counts), project name (explicit final_name), location,
// start_date, end_date. A blank sheet value means "keep the stored value" (never clears). Corrections are written by the audited replace path.
// Rigs are always held, whatever the action says: a rig needs a code, model and serial number that no workbook gives us.
import { CLIENT_NAME_MAX_LENGTH } from "../../../src/lib/client-name";
import { labelKey, parseIsoDate, validateName } from "./text";
import { fieldDiff, type Correction } from "../replace/audited-replace";
import type { Existing, ParsedSheet, SheetRow } from "./types";

export const PROJECT_NAME_MAX_LENGTH = 200;
export const LOCATION_MAX_LENGTH = 200;
const ROW_ID = /^[cpr]\d{1,4}$/;

export type PlanError = { row: string; message: string };
export type ClientRef = { kind: "existing"; id: string; name: string } | { kind: "new"; row: string; name: string };
export type PlannedClient = { row: string; name: string; key: string };
export type PlannedProject = { row: string; name: string; key: string; client: ClientRef; location: string; startDate: Date; endDate: Date | null };
export type Plan = {
  errors: PlanError[];
  clientsToAdd: PlannedClient[];
  projectsToAdd: PlannedProject[];
  exists: Array<{ row: string; type: string; name: string }>;
  corrections: Correction[];
  /** Stored clients / projects whose name is on no sheet row. Listed as a count; never deleted. */
  notInFile: { clients: number; projects: number };
  skipped: Array<{ row: string; type: string; name: string }>;
  held: Array<{ row: string; type: string; name: string; reason: string }>;
  merged: Array<{ row: string; type: string; name: string; into: string }>;
};

const finalNameOf = (r: SheetRow) => r.finalName || r.suggestedName;
const MAX_FUTURE_DAYS = 3 * 365;

export function buildPlan(sheet: ParsedSheet, existing: Existing, now = new Date()): Plan {
  const plan: Plan = { errors: [], clientsToAdd: [], projectsToAdd: [], exists: [], corrections: [], notInFile: { clients: 0, projects: 0 }, skipped: [], held: [], merged: [] };
  const err = (row: string, message: string) => plan.errors.push({ row, message });
  const byId = new Map<string, SheetRow>();
  for (const r of sheet.rows) {
    if (!ROW_ID.test(r.row)) { err(r.row || "(blank)", "row id must look like c01, p01 or r01"); continue; }
    if (byId.has(r.row)) { err(r.row, "duplicate row id"); continue; }
    byId.set(r.row, r);
  }

  const existingClientByKey = new Map(existing.clients.map((c) => [labelKey(c.name), c]));
  const existingProjectByKey = new Map(existing.projects.map((p) => [`${p.clientId}:${labelKey(p.name)}`, p]));
  const iso = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : null);

  // Pass 1: validate action and type on every row; settle rigs, holds, skips, review.
  const adds: SheetRow[] = [];
  const merges: SheetRow[] = [];
  for (const r of byId.values()) {
    const name = finalNameOf(r);
    if (r.type !== "client" && r.type !== "project" && r.type !== "rig") { err(r.row, `type must be client, project or rig (got "${r.type}")`); continue; }
    if (r.row[0] !== r.type[0]) { err(r.row, `row id prefix does not match type ${r.type}`); continue; }
    if (r.type === "rig") {
      // Scout F6: a rig row is never created, but an undecided or unrecognised action is a problem to settle, not something to hold quietly.
      if (r.action === "review") { err(r.row, "rig action is still 'review': decide skip or hold (a rig is never created by this import)"); continue; }
      if (r.action !== "add" && r.action !== "skip" && r.action !== "hold" && !r.action.startsWith("merge:")) { err(r.row, `action must be add, skip, hold, merge:<row> or review (got "${r.action}")`); continue; }
      if (r.action === "skip") plan.skipped.push({ row: r.row, type: r.type, name });
      else plan.held.push({ row: r.row, type: "rig", name, reason: "rigs are never created by this import (a rig needs a code, model and serial number)" });
      continue;
    }
    if (r.action === "add") adds.push(r);
    else if (r.action.startsWith("merge:")) merges.push(r);
    else if (r.action === "skip") plan.skipped.push({ row: r.row, type: r.type, name });
    else if (r.action === "hold") plan.held.push({ row: r.row, type: r.type, name, reason: "held by the Admin" });
    else if (r.action === "review") err(r.row, "action is still 'review': decide add, skip, hold or merge:<row>");
    else err(r.row, `action must be add, skip, hold, merge:<row> or review (got "${r.action}")`);
  }

  // Pass 2: clients. An add whose name already exists in the company is "exists", never an update.
  const clientRowRef = new Map<string, ClientRef>(); // sheet row id -> resolved client
  const newClientKeys = new Map<string, string>();
  for (const r of adds.filter((x) => x.type === "client")) {
    const name = finalNameOf(r);
    const bad = validateName(name, CLIENT_NAME_MAX_LENGTH);
    if (bad) { err(r.row, `client name ${bad}`); continue; }
    const key = labelKey(name);
    const found = existingClientByKey.get(key);
    if (found) {
      const changes = r.finalName ? fieldDiff({ name: found.name }, { name: r.finalName }, ["name"]) : [];
      if (changes.length) plan.corrections.push({ row: r.row, table: "Client", id: found.id, changes });
      else plan.exists.push({ row: r.row, type: "client", name: found.name });
      clientRowRef.set(r.row, { kind: "existing", id: found.id, name: found.name });
      continue;
    }
    const dup = newClientKeys.get(key);
    if (dup) { err(r.row, `client name is the same as row ${dup}: merge it (merge:${dup}) or skip it`); continue; }
    newClientKeys.set(key, r.row);
    plan.clientsToAdd.push({ row: r.row, name, key });
    clientRowRef.set(r.row, { kind: "new", row: r.row, name });
  }

  // Merges: only into an add row of the same type; they create nothing.
  const mergedAway = new Map<string, string>();
  for (const r of merges) {
    const target = r.action.slice("merge:".length).trim().toLowerCase();
    const t = byId.get(target);
    if (!t) { err(r.row, `merge target ${target || "(blank)"} is not on the sheet`); continue; }
    if (t.type !== r.type) { err(r.row, `merge target ${target} is a ${t.type}, this row is a ${r.type}`); continue; }
    if (t.action !== "add") { err(r.row, `merge target ${target} must have action add`); continue; }
    mergedAway.set(r.row, target);
    plan.merged.push({ row: r.row, type: r.type, name: finalNameOf(r), into: target });
  }

  const resolveClient = (r: SheetRow): ClientRef | null => {
    const ref = r.client.trim();
    if (!ref) { err(r.row, "client is required: put a client row id (e.g. c01) or an exact client name"); return null; }
    const lower = ref.toLowerCase();
    if (/^c\d{1,4}$/.test(lower)) {
      let id = lower;
      if (mergedAway.has(id)) id = mergedAway.get(id)!;
      const row = byId.get(id);
      if (!row || row.type !== "client") { err(r.row, `client ${ref} is not a client row on the sheet`); return null; }
      if (row.action === "hold") { err(r.row, `client ${ref} is held: the project can't be added yet`); return null; }
      const resolved = clientRowRef.get(id);
      if (!resolved) { err(r.row, `client ${ref} is not being added (action ${row.action}) and has errors or is skipped: use an existing client name`); return null; }
      return resolved;
    }
    const key = labelKey(ref);
    const fromSheet = plan.clientsToAdd.find((c) => c.key === key);
    if (fromSheet) return { kind: "new", row: fromSheet.row, name: fromSheet.name };
    const found = existingClientByKey.get(key);
    if (found) return { kind: "existing", id: found.id, name: found.name };
    err(r.row, "client was not found on the sheet or in the company");
    return null;
  };

  // Pass 3: projects.
  const projectKeys = new Map<string, string>();
  const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const latest = new Date(today.getTime() + MAX_FUTURE_DAYS * 86_400_000);
  for (const r of adds.filter((x) => x.type === "project")) {
    const name = finalNameOf(r);
    const bad = validateName(name, PROJECT_NAME_MAX_LENGTH);
    if (bad) { err(r.row, `project name ${bad}`); continue; }
    if (r.status === "needs-name" && !r.finalName) { err(r.row, "this is a weak guess: type the real project name in final_name"); continue; }
    const client = resolveClient(r);
    if (!client) continue;
    const key = labelKey(name);
    const scope = client.kind === "existing" ? client.id : `new:${client.row}`;
    const stored = client.kind === "existing" ? existingProjectByKey.get(`${client.id}:${key}`) : undefined;
    if (stored) {
      // Match -> replace candidate. Only non-blank sheet values are mapped; each one is validated like an add.
      let ok = true;
      const next: Record<string, string | null> = { name: r.finalName ? name : stored.name, location: stored.location ?? null, start_date: iso(stored.startDate), end_date: iso(stored.endDate) };
      if (r.location) { const lb = validateName(r.location, LOCATION_MAX_LENGTH); if (lb) { err(r.row, `location ${lb}`); ok = false; } else next.location = r.location; }
      if (r.startDate) {
        const d = parseIsoDate(r.startDate);
        if (!d) { err(r.row, "start_date must be a real date as YYYY-MM-DD"); ok = false; }
        else if (d < new Date(Date.UTC(1990, 0, 1)) || d > latest) { err(r.row, "start_date is outside 1990-01-01 and 3 years from today"); ok = false; }
        else next.start_date = iso(d);
      }
      if (r.endDate) {
        const d = parseIsoDate(r.endDate);
        if (!d) { err(r.row, "end_date must be a real date as YYYY-MM-DD or blank"); ok = false; }
        else if (d > latest) { err(r.row, "end_date is more than 3 years from today"); ok = false; }
        else next.end_date = iso(d);
      }
      if (ok && next.start_date && next.end_date && next.end_date < next.start_date) { err(r.row, "end_date is before start_date"); ok = false; }
      if (!ok) continue;
      const changes = fieldDiff({ name: stored.name, location: stored.location ?? null, start_date: iso(stored.startDate), end_date: iso(stored.endDate) }, next, ["name", "location", "start_date", "end_date"]);
      if (changes.length) plan.corrections.push({ row: r.row, table: "Project", id: stored.id, changes });
      else plan.exists.push({ row: r.row, type: "project", name });
      continue;
    }
    const dup = projectKeys.get(`${scope}:${key}`);
    if (dup) { err(r.row, `project name is the same as row ${dup} for this client: merge it or skip it`); continue; }
    let rowOk = true;
    const location = r.location;
    const locBad = validateName(location, LOCATION_MAX_LENGTH);
    if (locBad) { err(r.row, `location ${locBad} (a location is required)`); rowOk = false; }
    const start = r.startDate ? parseIsoDate(r.startDate) : null;
    if (!start) { err(r.row, "start_date must be a real date as YYYY-MM-DD"); rowOk = false; }
    else if (start < new Date(Date.UTC(1990, 0, 1)) || start > latest) { err(r.row, "start_date is outside 1990-01-01 and 3 years from today"); rowOk = false; }
    let end: Date | null = null;
    if (r.endDate) {
      end = parseIsoDate(r.endDate);
      if (!end) { err(r.row, "end_date must be a real date as YYYY-MM-DD or blank"); rowOk = false; }
      else if (start && end < start) { err(r.row, "end_date is before start_date"); rowOk = false; }
      else if (end > latest) { err(r.row, "end_date is more than 3 years from today"); rowOk = false; }
    }
    if (!rowOk || !start) continue;
    projectKeys.set(`${scope}:${key}`, r.row);
    plan.projectsToAdd.push({ row: r.row, name, key, client, location, startDate: start, endDate: end });
  }
  // Not in file: stored names that no sheet row names (any action). Counted only; never deleted.
  const sheetKeys = (t: string) => new Set([...byId.values()].filter((r) => r.type === t).flatMap((r) => [labelKey(r.suggestedName), labelKey(r.finalName)]));
  const ck = sheetKeys("client");
  const pk = sheetKeys("project");
  plan.notInFile = { clients: existing.clients.filter((c) => !ck.has(labelKey(c.name))).length, projects: existing.projects.filter((p) => !pk.has(labelKey(p.name))).length };
  plan.errors.sort((a, b) => a.row.localeCompare(b.row));
  return plan;
}

export function planSummary(plan: Plan) {
  return {
    clientsToAdd: plan.clientsToAdd.length,
    projectsToAdd: plan.projectsToAdd.length,
    corrections: plan.corrections.length,
    exists: plan.exists.length,
    notInFile: plan.notInFile.clients + plan.notInFile.projects,
    skipped: plan.skipped.length,
    held: plan.held.length,
    merged: plan.merged.length,
    rigsHeld: plan.held.filter((h) => h.type === "rig").length,
    errors: plan.errors.length
  };
}
