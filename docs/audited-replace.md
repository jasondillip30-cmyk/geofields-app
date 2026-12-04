# Audited replace on re-import (dec4 spec §3, Q3 reversed)

Corrected values on re-import **replace** the stored value on the **same row**. The 3 Dec "skip existing, never overwrite" rule is gone.
One mechanism (`scripts/lib/replace/audited-replace.ts`) is shared by every import. Today it covers **clients, projects** (master-data seed) and
**drilling summaries** (drilling import). **FxRate** plugs in when `feat/wave2-fxrate` merges (see the HOOK comment at the top of that file).

## Match, then replace

| Record | Match key | Mapped fields (a difference = a correction) |
|---|---|---|
| Client | company + normalised name | `name`, only when the Admin typed an explicit `final_name` (suggested spellings never rename) |
| Project | company + client + normalised name | `name` (explicit `final_name`), `location`, `start_date`, `end_date`. A blank sheet value keeps the stored value (never clears). |
| Drilling summary | company + project + date + hole | `rig`, `plod_ref`, `area`, `from_m`, `to_m`, `metres`, `work_hours`, `pack_move_set` |

Drilling order: (1) the same natural key = unchanged; (2) the same project + date + hole = correction; when one hole has several intervals that day
(two stored rows or two sheet rows), the pair must also share `from_m`, otherwise the row is an "ambiguous correction" error to settle on the sheet;
(3) anything else is a new row. A row with no hole can only be unchanged or new. Project, date and hole never change on a replace.

New rows still insert. Stored rows the file does not mention are counted as **not in file** and never deleted.

## The audited path

1. **Dry run**: stdout lists `REPLACE <row> (<table>): <field names>` (no values: they can be customer text) plus counts (`corrections`,
   `exists` = unchanged, `notInFile`). The full **old -> new per field** diff goes to a private file next to the sheet:
   `<sheet>.replace-diff-<code>.csv` (mode 0600, outside the repo, formula-neutralised). The file is created exclusively; if it is already
   there it is reused only when it is a regular 0600 file with exactly the same content, otherwise the dry run is refused. `.gitignore`
   covers `*.replace-diff-*.csv` and `*.drilling-manifest.json`.
2. **Admin sign-off on that diff**: with corrections, the printed code is the *Diff sign-off code*: sha256 over the sheet sha and every
   table, id, field, old and new value. `--execute` needs `--actor=<active Admin, exact lower-cased email match>` and that code. The code is
   re-checked against the plan rebuilt **inside** the transaction after the per-company advisory lock, so if the sheet or any stored value
   changed since the dry run, the run is refused ("sign-off does not match"). With no corrections the code is the sheet code, as before.
3. **Write**: for each correction, first an `AuditLog` row (`action = "replace"`, module `seed-master-replace` or `drilling-replace`;
   who = actor, when = createdAt, batch, table, id, sign-off, and every field as old -> new; `beforeValueJson` holds the old values), then
   the update of the same id. Everything (inserts, replaces, audit rows, the batch entry) is one transaction: any failure rolls all of it back.

## DrillingSummary stays locked outside the path

Migration `20261204140000_wave2_audited_replace` (additive: the trigger function body only; rollback restores the refuse-always lock) makes
the existing `DrillingSummary_locked` BEFORE UPDATE trigger refuse every UPDATE unless **all** hold:

- the transaction set `geofields.audited_replace` to the replace batch id with `set_config(..., true)` (transaction-local; it ends at commit or rollback);
- a `replace` audit entry for **this row** and company was written **in this transaction** (`AuditLog.xmin = pg_current_xact_id()`) and names
  **the same batch** (`afterValueJson.batch` = the GUC value; a malformed audit JSON is ignored, never an error);
- id, companyId, projectId, workDate, holeNumber, entrySource, billableAmount, importBatchId, sourceRef and createdAt are unchanged.

The trigger functions pin `search_path = public, pg_temp`, name `public."AuditLog"`, and stay `SECURITY INVOKER`. Row-level **DELETE** is also
refused (`DrillingSummary_no_delete`, Scout I-1), like TRUNCATE; a project or rig with summaries still gets its RESTRICT foreign-key 409. A
later undo-from-manifest needs its own audited path.

The BEFORE TRUNCATE guard and the CHECKs (`entrySource = IMPORT`, billable 0) are unchanged. Client and Project have no DB lock (the API edits
them); their replaces go through the same audit and sign-off code path.

Open point: `AuditLog` has no edit or delete path in the app, but there is no DB-level lock on it (a trigger would also block the
`actorId ON DELETE SET NULL` FK action). Raise if a DB lock is wanted.
