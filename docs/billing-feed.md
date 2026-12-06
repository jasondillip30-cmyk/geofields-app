# Billing feed (Wave 2, dec4 spec §2), milestone 1

Imported daily drilling summaries get a `billableAmount` computed **once** from the project's rate card and contract terms in force on the
summary date. No invoice, subscription, payment, revenue, stock or consumable row is ever written. The amount is internal: the summaries API
and screen do not return it (a later cost-visibility toggle decides who may see it).

## Schema (migration `20261204150000_wave2_billing_feed`, additive; rollback in `prisma/rollback/`)
- `ProjectBillingRateItem`: `effectiveFrom` / `effectiveTo` (DATE, NULL from = project start, NULL to = open-ended), FX provenance
  (`originalAmount`, `originalCurrency`, `fxRate`, `fxRateDate`, `fxSource`), CHECK to >= from, unique (projectId, itemCode, effectiveFrom).
  The old unique (projectId, itemCode) was dropped by the contract step `20261204180000_wave2_rate_history` (applied by `scripts/migrate-contract.ts` after the code is live): a code can now have several dated lines (see `docs/billing-rate-history.md`).
- `DrillingSummary.billableBasis` (`LINES` / `PER_METER` / `DAY_RATE` / `LUMP_SUM` / `NONE`; NULL = never priced). `DrillingSummary_billing_check`
  (imported only, amount >= 0, known basis, NULL basis => amount 0) replaces `DrillingSummary_entry_check` (which forced amount 0).
- `DrillingSummary_refuse_update`: same audited replace path; additionally a priced amount/basis changes only together with a measured field
  (metres, work hours, from/to, pack/move, rig). NULL or NONE rows may be priced.

## Calculator (`src/lib/billing/summary-billable.ts`, reuses `drill-report-billable-amount.ts`)
- Lines: METER_DRILLED x metres (m), WORK_TIME x work hours (hr), each only when a rate with that code is in force on the date; units must match
  (synonyms m/metre/meter, hr/hour); a mismatch adds 0 and is a `REVIEW` line in the dry run.
- No line has a rate: PER_METER = metres x contractRatePerM; DAY_RATE = one day rate per project-day; LUMP_SUM = 0 (stays on the project); else NONE.
- Half-up to cents. Rate lines in a non-USD currency without a booked `fxRate` never price anything.

## Importer (`npm run db:import:drilling`)
New rows are priced at insert. A correction of a measured field re-prices. A stored row that was never priced (NULL/NONE) and is billable now
becomes a pricing-only correction (`billable_amount`, `billable_basis`) that needs the diff sign-off code like any correction; old values go to
the audit log. A priced row is never re-priced by a rate-card edit. stdout shows counts by basis only; amounts appear only in the private 0600 diff CSV.

## Fixes after review (feat/wave2-billing-feed fix commit)
- Sentinel SF: a non-USD rate line without a booked `fxRate` is **held**: when it is in force for a summary's line, the summary stays unpriced
  (basis NONE, amount 0, `REVIEW ... no booked FX rate` in the dry run). It never falls back to the contract rate and never bills the other lines
  alone. Once the rate is booked, the next re-import prices it through a signed pricing correction.
- Scout F1: money is exact. Quantities and rates are parsed to scaled integers (a JS number via its shortest decimal text, e.g. 1930.215),
  multiplied and summed exactly, then rounded ROUND_HALF_UP to cents (5.00 m x 1930.215 = 9651.08). A deterministic 5000-case fuzz test
  checks against Prisma.Decimal.
- Scout F2: `GET /api/audit-logs` passes before/after values through `redactCostFields` (`src/lib/cost-visibility.ts`): billable_*,
  rates, contract values, revenue, margin, cost-per-metre keys and `{field, old, new}` changes of those keys show "hidden" to every role
  except ADMIN. The cost toggle (dec4 §1) will drive the same helper.

## LINES also bill RIG_MOVE and STANDBY (feat/wave2-billing-lines)
Jason's answer to Q2. Same rules as every other line: computed once at import, from the rate card in force on the summary date; a priced row is never re-priced by a rate-card edit; exact half-up money; amounts only in the private diff CSV and under the cost toggle.
- **RIG_MOVE** (unit `move`, synonyms `moves`): quantity = the summary's `packMoveSet` (sheet column `pack_move_set`, read from "Pack move set"). It is the only move data a summary has. It counts as a number of moves only when it is a whole number; a fraction (it could be hours) is a REVIEW line that adds 0. A rate unit other than `move` is a unit-mismatch REVIEW (adds 0). A held (non-USD, no FX) RIG_MOVE rate leaves the summary NONE, like every other held line.
- **STANDBY** (unit `hour`): the drilling-summary import has **no standby-hours field** (not in the sheet, `DrillRow`, `StoredSummary` or `DrillingSummary`; only the live drill report has `standbyHours`). So when a STANDBY rate is in force the summary gets a REVIEW line "no source field" and the line adds 0. No field was invented; billing standby needs a new source column (see the report's questions).
- The CLI prints `REVIEW <row>: ...` (row id and item code only) for both cases, and the plan summary counts `missingSourceLines` and `notWholeMoveLines`. No migration: `packMoveSet` is already a measured field in the compute-once trigger.

Live drill-report pricing by report date: see billing-live-pricing.md.

## Update (5 Dec 2026): pack / move / set and standby are HOURS (feat/post-launch-setup-standby-billing-v2)

Bill both as hours x the project's own rate. Two dedicated rate items per project, **SETUP_HOURS** (pack / move / set-up) and **STANDBY_HOURS** (unit `hour`), appear in project rate setup and are mapped by the rates importer. For a drilling summary the `pack_move_set` value is read as **hours** when a SETUP_HOURS (or older PACK_MOVE_SET) rate is in force, fractions included. A per-move RIG_MOVE rate is used only if a project has one **and has no SETUP_HOURS rate** (never both, so nothing is billed twice). A missing rate (none in force on the summary date) is a REVIEW line (`missingRate`: row + item code only, counted as `missingRateLines`), never a silent 0 and never another date's rate. The summary import still has no standby-hours column, so STANDBY_HOURS stays a `missingSource` REVIEW there. See `docs/billing-setup-standby.md` for the live drill-report side.
