# Pack / move / set-up and standby billing (drill report)

Jason confirmed 5 Dec 2026: pack / move / set-up time and standby time are billed as **hours x the project's own rate**, automatically, like metres and work hours.

## Rates
Two per-project rate items (Project setup > rates, and the rates importer): **SETUP_HOURS** ("Pack / move / set-up hours", unit `hour`) and **STANDBY_HOURS** ("Standby hours", unit `hour`). Older names (PACK_MOVE_SET, STANDBY) on a project still price; when both names are in force the canonical code wins (no double billing). Rates are dated (rate history): a report is priced with the rate in force on its **report date**. A per-move rate is kept only on projects that already have one (summary import path; see billing-feed.md). F-SS1: when a SETUP_HOURS (or PACK_MOVE_SET) rate is in force on the report date, a per-move RIG_MOVE / RIG_MOVES line is not billed on that report, so a crew that records both the move count and the set-up hours is not billed twice.

## Drill report
`DrillReport.setupHours` (new, `Float`, default 0, CHECK >= 0 and finite) and the existing `standbyHours`. On create/update the server derives one SETUP_HOURS and one STANDBY_HOURS line from the report's hours (hours > 0) and prices them with the other lines through `priceReportBillable`; the amount is stored (`billableAmount`) and rate edits never re-price a stored report. Anything the client sends for those two codes is replaced by the server's own line when the report has hours; with 0 hours an explicit line stays as sent. PATCH without `setupHours` keeps the stored value; an invalid value is a 400. F-SS4/F-SS6: blank set-up and standby hours both mean 0; a negative or non-numeric value is refused for both in the API (`hours-input.ts`) and in the entry form, never stored.

## Missing rate = REVIEW
If the hours are > 0 and no rate is in force on the report date (or the unit is not hours), the line adds 0 **and** a flag is stored in `DrillReport.billingReview` (code, hours, reason) and listed as `unpriced` in the reports GET. It is never a silent 0; a rate added later does not hide it. F-SS7: if a rig move is recorded (a per-move line or the report's rigMoves) while a SETUP_HOURS rate is in force and set-up hours are 0 or blank, the move is not billed and `billingReview.moveUnbilled` is stored and shown as Needs review. A held (non-USD, no FX) rate leaves the whole report unpriced, as for any line.

## Costs visibility
No new money field: amounts and rates are the existing COST_KEYS (`billableAmount`, `unitRate`, ...), redacted by the cost toggle. Hours, codes, dates and review flags are operational and stay visible. `scripts/test-mc-cost-keys-stack.ts` (pure) and `test-mc-setup-standby-billing-db.ts` (real toggle, costs OFF) prove it.

## Migration
`prisma/migrations/20261206153000_post_launch_setup_standby_billing` (expand, dated after the launch 20261205190000 company-plans and 20261205210000 invoice-request migrations): `ADD COLUMN IF NOT EXISTS setupHours`, `billingReview`, CHECK added NOT VALID then VALIDATEd. Re-runnable. Rollback: `prisma/rollback/20261206153000_post_launch_setup_standby_billing.down.sql` (drops the check and columns and the `_prisma_migrations` row). Not applied to any remote database.
