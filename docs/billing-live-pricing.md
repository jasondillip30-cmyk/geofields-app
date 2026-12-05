# Live drill-report pricing by report date (Wave 2, dec4 spec §2, billing "live pricing")

The live drill-report routes now price with the `ProjectBillingRateItem` line **in force on the report date**, using the same helpers as the drilling-summary
feed (`src/lib/billing/summary-billable.ts`: `ratesInForce`, `canonicalUnit`, exact BigInt decimals, half-up cents). The new entry point is
`priceReportBillable` in `src/lib/billing/report-billable.ts` (pure); the old undated float calculator `calculateDrillReportBillableAmount` is no longer called by any route.

## Routes changed
| Route | Before | Now |
|---|---|---|
| `POST /api/drilling-reports` | stored `billableAmount` from ALL active rate lines, no dates, float sum | rate in force on the report date, exact half-up; audit entry carries `billableBasis` and the unpriced item codes |
| `PATCH /api/drilling-reports/[reportId]` | same | same new rule, using the edited report's (new) date; recomputed because the report itself is edited |
| `GET /api/drilling-reports` (list and stats, including the POST echo's stats) | recomputed at read time from the CURRENT active rate lines | recomputed at read time from the rate in force on each report's own date |
`/status` and the offline sync route store or return the stored amount (offline create goes through `POST`, so it is priced the same way); nothing else computes a drill report's `billableAmount`.

## Rate in force on date D
Same item code, active, `effectiveFrom <= D` (**NULL = the project start date**) and (`effectiveTo` NULL or `D <= effectiveTo`); from and to are inclusive; several dated lines for one code: the latest start wins.

## Rules (unchanged where the old calculator had them)
- Report with billable lines: each line is quantity x the rate in force, summed exactly, rounded half-up to cents once (5 m x 1930.215 = 9651.08; no float product).
- A line with **no rate in force** or a **unit mismatch** adds 0 and is listed (`unpriced` in the audit entry). It never falls back to the contract rate and never takes another date's rate. (On save, the old line validation still refuses a unit mismatch with a 400 and a code that is not on the card; a code that is on the card but not in force on the date is accepted and unpriced.)
- A line whose rate in force is **held** (non-USD original with no booked `fxRate`) leaves the whole report unpriced (0, basis NONE): never priced as USD, no fallback, other lines not billed alone. Same as the drilling summaries.
- **Legacy contract fallback (kept, it is the old behaviour):** a report with NO billable lines is priced as metres x `Project.contractRatePerM`, whatever the contract type, without consulting the rate card.
- Inactive lines are never in force (as before).

## What re-prices what (documented existing behaviour)
- The **stored** `DrillReport.billableAmount` is written only by create and edit. A later rate-card edit never changes it (tested). Editing the report (date, lines, metres) re-prices it with the rate in force on the report's date.
- The **list** has always recomputed the amount at read time from the rate card (it does not show the stored column). That is unchanged: an in-place edit of a rate line's value shows in the list for reports in its window, while the stored column keeps the price at save time. What is new is that the list uses each report's date, so a rate that starts later (or ended earlier) no longer prices an earlier report. Question for Jason: should the list show the stored amount instead?

## Responses and redaction
No response shape changed. Money in the list, stats, POST echo and PATCH echo is redacted exactly as before by `redactCostFields` when costs are OFF for the role (`test-mc-live-pricing-db` asserts the Manager's list equals the Admin's list run through `redactCostFields`, and the POST/PATCH/audit responses carry no amounts). The cost toggle (feat/wave2-cost-toggle) is untouched. The audit `after` payload gained `billableBasis` (a cost key, hidden from roles with costs OFF) and `unpriced` (item codes only).

Tests: `scripts/test-billing-live-pricing-lib.ts` (pure), `scripts/test-mc-live-pricing-db.ts` (routes on Postgres).
