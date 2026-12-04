# Master-data seed: Clients and Projects from an Admin review sheet

Wave 2, item 1. **Ships after Wave 1. No schema change and no migration.** It is a command-line tool, not an app feature: nothing in the running app calls it.

What it does: reads one or more customer workbooks (`.xlsx`), writes a **review sheet** (CSV plus a printable HTML view), and, after an Admin has edited the CSV, **creates the Clients and Projects the Admin approved**, for one company, in one transaction, with an audit entry per row.

What it never does: update or delete anything, create or change a **rig** (rig rows are always held; a rig row still on `review`, or with an action that is not add/skip/hold/merge, blocks the import), touch another company, run against production, store a customer file, or print a customer's text (output carries row ids, counts and messages only).

## Commands

```
npm run db:seed:master -- extract --company=<code> --input=<file.xlsx> [--input=...] --out=<dir outside the repo>
npm run db:seed:master -- import  --company=<code> --sheet=<review.csv>                  # dry run (default): prints the plan, writes nothing
npm run db:seed:master -- import  --company=<code> --sheet=<review.csv> --execute --actor=<admin email> --sign-off=<12 hex>
```

1. **extract** reads the workbooks (read-only) and the company's existing Client and Project names (read-only, to pre-mark what exists). It writes `review-sheet.csv` and `review-sheet.html` (mode 0600, never overwrites) into `--out`. Nothing is written to the database.
2. The Admin edits the CSV (see the format below).
3. **import** (dry run) validates every row and prints the plan plus a **sign-off code** (the first 12 hex characters of the sheet's SHA-256). Exit code 2 if any row has a problem. A sheet with row problems prints **no** sign-off code.
4. **import --execute** needs `--actor` (an **active Admin** of that company; the email is looked up inside the company and never printed) and the sign-off code of the exact sheet that was dry-run. It writes a manifest next to the sheet (`<sheet>.seed-manifest.json`: ids and counts, no names, mode 0600).

## Safeguards

- Production (`VERCEL_ENV` or `NODE_ENV` = production) and any host in `GEOFIELDS_PROD_DB_HOSTS` are refused before connecting; a remote host fails closed when that list is missing. Importing into production needs its own reviewed change. Hosts are never printed in full. Local databases only unless a host is named, exactly, in `GEOFIELDS_SEED_ALLOWED_HOSTS` (comma-separated; for a QA database someone chose on purpose): any other remote host is refused even when it is not on the production list.
- Company scoping: `Company` is read with the base client, everything else through the company-scoped client inside `runAsCompany`. `companyId` is passed explicitly on every create (100500 drops the column default) and the id that comes back is checked.
- One transaction: the plan is rebuilt from the rows that exist inside the transaction, every row and its audit entry commit together, and any error rolls everything back. A re-run creates nothing and writes nothing (not even an audit entry). Two imports of the same company at once are serialised by a transaction-scoped `pg_advisory_xact_lock` per company, taken before the plan is rebuilt, so the second one sees the first one's rows and creates nothing.
- Files stay off the repo: an input, sheet, output directory or manifest inside the repository (symlinks resolved) is refused. `.gitignore` also covers `*.xlsx`, `*.xlsm`, `review-sheet.*`, `*.review.csv` and `*.seed-manifest.json` as a safety net.
- The `.xlsx` reader is built into the tool (node:zlib only, no new dependency) and fails closed: it reads cached values and never evaluates a formula or follows a link. Refused: macros, external links, embedded objects, encrypted or zip64 files, DOCTYPE or ENTITY in the XML, a formula with no cached value, an error value, an external reference, a file over 10 MB, over 50 MB uncompressed (checked from the central directory and again on inflate), more than 20 sheets, 20,000 rows, 50 columns, 10,000 characters in a cell or 500,000 cells. Errors name the sheet and cell, never its content. Also refused: Excel 4 macro sheets, dialog sheets, `connections.xml`, `customUI`, a lone `vbaProjectSignature.bin`, and an archive with two entries of the same name (by name, by content type and by relationship type); single- and double-quoted XML attributes are both read.
- CSV injection: text that starts with `=`, `+`, `-`, `@` or a tab gets a leading `'` in the exported CSV and HTML and is restored on import. The HTML escapes every value and keeps that apostrophe (the HTML file may be opened in a spreadsheet).

## What extract looks for

Structure only, no guessing from free text:

- **Clients**: a title-block label `Company`, `Client` or `Customer` in the first 8 rows of a sheet (value in the same cell after a colon, or the next cell to the right).
- **Projects**: the `PROJECT` / `Project Name` column (header in the first 10 rows). Weaker guesses (title-block `Job No`, `Area` / `Location`, and job-like sheet names) are marked `needs-name`: the Admin must type the real name in `final_name` or skip them.
- **Never**: dates, period-ending cells, totals, pivot sheets (`Row Labels`), empty sheets, and anything that looks like a rig. No rig label exists in these workbooks, so no rig row is produced.
- Names are grouped only when identical after trimming, collapsing spaces and ignoring case. `Acme-Mining` and `Acme Mining` stay separate rows; a "looks like" note is added, never an automatic merge.
- More than 500 distinct names stops the extract (a column that long is not a project list).

## Review sheet format (v1)

Line 1: `#review-sheet,v1,<company code>`. Line 2: the header. Then one row per name.

| column | meaning | edited by the Admin |
| --- | --- | --- |
| `row` | `c01`.. clients, `p01`.. projects, `r01`.. rigs | no |
| `type` | `client`, `project` or `rig` | no |
| `suggested_name` | the name found, normalised | no |
| `final_name` | the name to create, if different (blank = use the suggestion) | yes |
| `action` | `add`, `skip`, `hold`, `merge:<row>`, or `review` (not decided: blocks the import) | yes |
| `client` | projects only: a client row id (`c01`) or an exact client name (on the sheet or already in the company) | yes |
| `location` | projects only, **required** (the Project table requires it) | yes |
| `start_date` | projects only, **required**, `YYYY-MM-DD` | yes |
| `end_date` | projects only, optional, `YYYY-MM-DD`, not before the start | yes |
| `status` | context: `new`, `exists`, `needs-name` | no |
| `sources` | context: `<file id>:<sheet name>` (file id = first 8 hex of the file's SHA-256, not its name) | no |
| `notes` | context: spellings, "looks like" hints | no |

Actions: `add` creates it (a name that already exists in the company is reported as `exists`, never updated); `skip` leaves it out; `hold` parks it (nothing is created); `merge:<row>` means the same as that `add` row (creates nothing; projects pointing at the merged client row use the target); `review` blocks the import. Rig rows are held whatever the action says.

Row-level errors are all reported at once, by row id, for example `p03: start_date must be a real date as YYYY-MM-DD`.

## What a created Project looks like

Same as the API: `status` from the start date (`PLANNED` for a future start, else `ACTIVE`), `closedAt` from a past end date, no rigs, contract and estimate fields at their defaults. **It has no billing rate lines and no setup artifacts** (budget plan, team members): the Project form requires an active billing line, so an Admin must add billing in the app before reports or invoices can use the project.

## Not built (next slice)

- Undo from the manifest. The manifest records every created id so a reviewed undo can be added.
- A rehearsal on real customer files (needs Jason's approval; keep the files off the repo).

## Corrections (dec4 §3)

An `add` row that matches an existing client or project is a **correction** when a mapped field differs; it is replaced in place through the audited path (diff file, Diff sign-off code, old values in the audit log). See `docs/audited-replace.md`.
