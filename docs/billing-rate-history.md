# Dated rate history

Migration `20261204180000_wave2_rate_history` lets a project hold several `ProjectBillingRateItem` lines for one item code. Operations notes (locks, re-run, rollback, drift) are in `docs/multi-company-migrations.md`.

## Table rules
- One line per (project, item code, `effectiveFrom`) (unique index).
- At most one line per (project, item code) with `effectiveFrom` NULL (partial unique index; NULL = "from the project start"). A second one is rejected by the database.
- Inactive lines do not price anything.

## The rate in force (one line, always)
On a date D, per item code: active lines with `effectiveFrom <= D` (NULL = project start) and (`effectiveTo` NULL or `D <= effectiveTo`); both ends inclusive.
If several are in force, the **latest start wins** (a newer line supersedes an older open-ended one without closing it; an exception window with an end date hands back to the earlier line after it).
A tie on the start day can only be a NULL-from line and a line dated exactly the project start: the explicit date wins. Code: `ratesInForce` in `src/lib/billing/summary-billable.ts` (pricing, billing feed, live pricing, spending breakdown all use it on the document's own date).

## One card line per code (display and setup)
Screens that show or edit "the rate card" rather than a price on one date use `pickCardRows` (`src/lib/billing/rate-history.ts`): the line in force today, else the latest that already started, else the earliest future one. Used by project setup and detail, the offline field setup (and its billing version hash), the dashboard rate label, and the spending rate card and stage bands. Projects without history see exactly what they saw before.
Saving the project setup edits the card line of each code in place (rate or unit change clears its FX provenance), adds a plain "from project start" line for a new code, and removes all lines of a code the form no longer lists. It never deletes the other dated lines of an edited code.

## Import
`docs/billing-rates-import.md`: a new start date adds a line; the same start date with a different value stays REVIEW; the same value is a no-op.

## Validation of report billable lines
`validateDrillReportBillableLinesForProject` validates against the line for the report's date (`pickCardRows` with the report date), so a code with history is no longer flagged as overlapping bands with itself.
