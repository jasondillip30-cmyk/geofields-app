# Rates and contract import (Wave 2, dec4 spec §2, billing M2)

`npm run db:import:rates` loads **project rate lines** (`ProjectBillingRateItem`) and **contract terms** (`Project.contractType`, `contractRatePerM`,
`contractDayRate`, `contractLumpSumValue`, and `estimatedMeters` / `estimatedDays` when given) into ONE company from an Admin-reviewed sheet. It follows the
other importers (master-data seed, drilling summaries): built-in xlsx reader, review CSV + HTML, dry run by default, sign-off code, Admin actor, per-company
advisory lock, audit entries, manifest only when rows were created, production DB guard (`DATABASE_URL`), hosts masked, no secrets or customer text printed.
No migration: it writes tables the billing feed already added.

```
npm run db:import:rates -- extract --company=<code> --input=<file.xlsx> --out=<dir outside the repo>
npm run db:import:rates -- import  --company=<code> --sheet=<rates-review-sheet.csv>                  # dry run, writes nothing
npm run db:import:rates -- import  --company=<code> --sheet=<...csv> --execute --actor=<admin email> --sign-off=<12 hex>
```

## What it never does
- Create or change a project, client, rig, invoice, subscription, payment or revenue row. A row naming a project that does not exist in the company is an
  **ERROR** (the sheet is blocked and gets no sign-off code until the row is fixed, skipped or held).
- Overwrite, reactivate or delete anything. If EVERY stored line of an item code is INACTIVE (the code was removed or archived in project setup), any sheet row for that code, same start date or a new one, is a REVIEW row (`inactive`): nothing is written, nothing is reactivated and no active line is added. Restore the code in project setup first, then re-run. A second dated line for a code needs the rate-history contract step; on the old schema the dry run lists that row as an ERROR (so it is never "to add" and no sign-off code is printed) and the apply stops with "Safety stop: ... needs the rate-history contract step ... Nothing was written." in the same words.
- Overwrite or delete anything. Stored rate lines are never updated. Contract terms are written only on a project whose terms are still empty (contract
  rate, day rate, lump sum, estimated metres and days all 0); the UPDATE itself repeats that condition, so a concurrent edit rolls the whole import back.
- Read pay columns (pay, wage, salary, crew, cost, invoice, revenue, margin): sheets named like that are skipped and those columns are not read.

## Sheet (`#rates-review-sheet,v1,<company code>`)
Columns: `row, source, kind, project, client, item_code, label, unit, rate, currency, effective_from, effective_to, stage, depth_from, depth_to, contract_type, rate_per_m, day_rate, lump_sum, est_metres, est_days, action, status, notes`.
`kind` is `rate` (one line) or `contract` (the header). `action` is `add | skip | hold | review` (`review` blocks). A rate row leaves the contract columns empty and
the reverse. `extract` fills the project when a sheet's title block (Client, Job No / project) matches exactly one existing project; otherwise the row is `review`.

Numbers are compared in normal form: 70, 70.0 and 70.00 are the same value (against stored rows and within the sheet), so formatting never makes a conflict.

## Mapping and rules
| Sheet | Stored | Rule |
|---|---|---|
| item_code | `itemCode` | upper-cased, non-alphanumerics become `_`; built-in codes (`METER_DRILLED`, `WORK_TIME`, ...) or custom; `METER_DRILLED_*` allowed for depth bands |
| label | `label` | blank takes the built-in label |
| unit | `unit` | meter (m, metre), hour (hr, hrs), move, each, run, shot, ori, day; anything else is an ERROR. A known unit that is not the built-in unit for the code (e.g. `METER_DRILLED` in hours) is a **REVIEW** row and is not written |
| rate, currency | `unitRate` (USD), `originalAmount`, `originalCurrency` | rate above 0, up to 6 decimals as written (`85.1234560` has 7 and is refused; `70.00` is fine). Currency from a known list (USD default); unknown is an ERROR |
| effective_from / effective_to | `effectiveFrom` / `effectiveTo` | `YYYY-MM-DD`; **blank from = NULL = project start**; blank to = open ended; to must not be before the start |
| stage, depth_from, depth_to | `drillingStageLabel`, `depthBandStartM`, `depthBandEndM` | meter lines only; both depths or neither; to > from |
| contract_type | `contractType` | Per metre / Day rate / Lump sum; the matching rate is required and above 0, the other two must be empty or 0 |

**Non-USD.** The billing feed prices only USD or a line with a booked `fxRate`; a non-USD line without one is held. So a non-USD rate or contract is converted to USD
with the FX rate for its effective date (`FxLookup`: units of currency per USD, BoT daily mean with last-published fallback) and stored with `originalAmount`,
`originalCurrency`, `fxRate`, `fxRateDate`, `fxSource`. With no rate for the date, the row is **withheld**: listed as REVIEW, nothing is written, and a later run writes it once
the rate is booked. On this build no FX source is wired into the CLI (the `FxRate` table lives on `feat/wave2-fxrate`, not merged here), so every non-USD row is withheld
until it is; the converter and provenance storage are covered by tests with an injected lookup.

**Dated rate history.** A code may have several lines, one per start date (blank start = the project start date). A line whose start date is new for that code is **added** (it supersedes the earlier line from that date; nothing stored is changed). A line on a start date the code already has: same values = `alreadyStored` (no-op); different values = REVIEW (`differsFromStored`, never written). A blank start and an explicit project-start date are the same line. In the sheet, two rows for one code and start date must match (an exact repeat is a duplicate, a different one is an ERROR). Overlapping windows are allowed; the rate in force is the latest start (`docs/billing-rate-history.md`). Needs migration `20261204180000_wave2_rate_history` applied first.

## Sign-off, audit, manifest
- `--execute` always needs `--actor` (an active Admin of that company, exact email) and `--sign-off`. The code binds the sheet **and** the plan (rows, values, converted
  rates), is printed by the dry run only when there are no ERROR rows, and is checked against the plan rebuilt inside the apply transaction: a changed sheet, stored value or FX rate makes it stale.
- Audit (`module rates-import`): one entry per touched project (before/after contract values use cost-key names, which the audit API hides from non-Admins) and one for the batch (sheet hash, batch id and counts; the sign-off code is not stored there, it is stale after the apply). No amounts in descriptions.
- Manifest `<sheet>.rates-manifest.json` (0600, never overwritten) only when rows were created or contract terms set; an idempotent re-run writes nothing, not even an audit entry.
- stdout: counts and row ids only (no names, no amounts).

Tests: `scripts/test-billing-rates-import-lib.ts` (pure), `scripts/test-mc-billing-rates-import-db.ts` (Postgres).

## Retired hour names are refused (F-SS2)
A rate row whose `item_code` is STANDBY, PACK_MOVE_SET or a variant (`stand-by`, `standby time`, `STANDBY_HRS`, `pack/move/set`, `SET_UP_HOURS`, `setup`, `PACK_MOVE` ...) is an **error** (the whole sheet is blocked, nothing is written): `item_code X is a retired name: use STANDBY_HOURS (unit hour)` or `... use SETUP_HOURS (unit hour)`. Reason: pricing reads the canonical items first, so an imported older name would be silently ignored. Lines an older project already has with those names still price. The drill-report line check says the same when a report line uses a retired name that is not on the project's rate card. Tests: `test-billing-rates-import-lib`, `test-mc-billing-rates-import-db`, `test-mc-setup-standby-billing-db`.
