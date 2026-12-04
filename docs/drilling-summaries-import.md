# Historical drilling summaries import (Wave 2 item 3)

Imports old drilling charge/metre sheets (the `DD_Charges` family) into ONE company as **summaries**, not plods. Same flow as the master-data seed
(`docs/master-data-seed.md`): extract to a review sheet, Admin edits it, dry run, sign-off code, `--execute`.

```
npm run db:import:drilling -- extract --company=<code> --input=<file.xlsx> [--input=...] --out=<dir outside the repo>
npm run db:import:drilling -- import  --company=<code> --sheet=<drilling-review-sheet.csv>                  # dry run
npm run db:import:drilling -- import  --company=<code> --sheet=<...csv> --execute --actor=<admin email> --sign-off=<12 hex>
```

## Run order
1. Wave 1 is live. 2. Apply migration `20261204120000_wave2_drilling_summary_expand` (additive: one new table, nothing existing is altered).
3. Seed the clients and projects first (`db:seed:master`): this import never creates a project, client or rig. 4. Extract, edit, dry run, execute.

## What it reads
A sheet qualifies when its header row (first 12 rows) has a date column (`Quote Items` / `Date`) and at least two of `Hole No`, `Plod No`, `From`, `To`,
`HRS`, depth-band columns (`0-50m`, `50+`). Read: date, hole, plod, from, to, hours, pack-move-set, depth bands (metres = band sum, else To minus From).
**Never read:** rate, pay, crew, salary, cost, invoice or revenue columns. Billable amount is stored as 0.
Dates: ISO, `4 Mar 2021`, an Excel serial, or a day-first slash date (`01/02/2021` = 1 Feb 2021). A d/m/y that does not exist (`31/02/2021`, `02/13/2021`) is left empty, flagged, and the row starts as `review`.

## Links
- **Project:** an existing project of this company, matched by exact name (case and spacing ignored) from the sheet's Job No, sheet name, then Area/Location;
  an Admin can type any project name in the `project` column. Two projects with one name: fill `client`.
- **Client:** not stored on the summary. It is the project's client; the `client` column only suggests or disambiguates and must match the project's client.
- **Rig:** optional; the `rig` column must be an existing rig code. The sheets rarely name a rig, so it is usually empty (no rig is guessed, none created).

## Review sheet actions
`add` import | `skip` leave out | `hold` park | `review` undecided (**blocks** the import). Defaults: complete row with a known project `add`; sparse row (no hole and
no metres) `skip`; unknown project or date `review`. The dry run prints row ids and messages only (never customer text) and gives a sign-off code only when there are no errors.

## Behaviour
Insert-only, idempotent (re-running a sheet adds nothing; so does the same row on another sheet): each summary has a natural key (date, hole, plod, from, to, metres, hours,
pack-move, area), unique per project. One transaction under a per-company advisory lock; the audit entry is written in that transaction; a 0600 manifest (ids and counts) is written next to the sheet, but only when this run created at least one row (an idempotent re-run writes no manifest).
Rows are locked: a database trigger refuses `UPDATE` (delete stays possible for a later undo-from-manifest). Local and listed QA databases only (production refused).
`DrillReport`, revenue, invoices and billing are never touched; the live plod flow does not read this table.

Rollback of the migration: `prisma/rollback/20261204120000_wave2_drilling_summary_expand.down.sql` (roll the importer back first; the sheet and manifest can re-import).

## Corrections (dec4 §3)

A row that matches a stored summary on project + date + hole (plus `from_m` when a hole has several intervals that day) but differs in a mapped field is **replaced in place** through the audited path; the UPDATE lock admits only that path. See `docs/audited-replace.md`.

## Read-only screen (`/drilling-summaries`)

`GET /api/drilling-summaries` and the page `src/app/drilling-summaries/page.tsx` list imported summaries for the current company only (scoped
client). Permission `drilling:view`, as for the drilling reports list. Filters: `projectId`, `from` / `to` (YYYY-MM-DD, inclusive on the work
date). Always paged (GF-9 keyset cursor on work date, createdAt, id; `limit` default 50, max 200; `order=asc` for oldest first); no default date
window. No money field is returned (billable amount and rates stay off this screen). GET is the only handler, and the page has no add, edit,
delete or import control: summaries change only through the audited re-import replace.
