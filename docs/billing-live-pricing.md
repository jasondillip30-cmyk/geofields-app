# Live drill-report pricing by report date (Wave 2, dec4 spec §2, billing "live pricing")

The live drill-report routes now price with the `ProjectBillingRateItem` line **in force on the report date**, using the same helpers as the drilling-summary
feed (`src/lib/billing/summary-billable.ts`: `ratesInForce`, `canonicalUnit`, exact BigInt decimals, half-up cents). The new entry point is
`priceReportBillable` in `src/lib/billing/report-billable.ts` (pure); the old undated float calculator `calculateDrillReportBillableAmount` is no longer called by any route.

## Routes changed
| Route | Before | Now |
|---|---|---|
| `POST /api/drilling-reports` | stored `billableAmount` from ALL active rate lines, no dates, float sum | rate in force on the report date, exact half-up; audit entry carries `billableBasis` and the unpriced item codes |
| `PATCH /api/drilling-reports/[reportId]` | same | same new rule, using the edited report's (new) date; recomputed because the report itself is edited. A PATCH that omits `billableLines` keeps the stored lines and prices them |
| `GET /api/drilling-reports` (list and stats, including the POST echo's stats) | recomputed at read time from the rate card | **shows the stored amount**; recomputes only when nothing is stored (legacy rows that were never priced) |
`GET /api/spending/summary` revenue breakdown (when a project is selected) uses the rate in force on each report's date, not one current rate for every report.
`/status` and the offline sync route store or return the stored amount (offline create goes through `POST`, so it is priced the same way); nothing else computes a drill report's `billableAmount`.

## Rate in force on date D
Same item code, active, `effectiveFrom <= D` (**NULL = the project start date**) and (`effectiveTo` NULL or `D <= effectiveTo`); from and to are inclusive; several dated lines for one code: the latest start wins.

## Rules (unchanged where the old calculator had them)
- Report with billable lines: each line is quantity x the rate in force, summed exactly, rounded half-up to cents once (5 m x 1930.215 = 9651.08; no float product).
- A line with **no rate in force** or a **unit mismatch** adds 0 and is listed (`unpriced` in the audit entry and on the POST/PATCH echo). It never falls back to the contract rate and never takes another date's rate. (On save, the old line validation still refuses a unit mismatch with a 400 and a code that is not on the card; a code that is on the card but not in force on the date is accepted and unpriced.)
- A line whose rate in force is **held** (non-USD original with no booked `fxRate`) leaves the whole report unpriced (0, basis NONE): never priced as USD, no fallback, other lines not billed alone. Same as the drilling summaries.
- **Legacy contract fallback (kept, it is the old behaviour):** a report with NO billable lines is priced as metres x `Project.contractRatePerM`, whatever the contract type, without consulting the rate card — except a report dated before the project start.
- **Before the project start:** the report stays unpriced (0, basis NONE), including when it would otherwise have used the contract fallback, and is flagged `unpriced.beforeProjectStart`. The flag uses the same `unpriced` object as the other review flags (`noRate`, `unitMismatch`, `held`) and is returned on the audit row, the POST/PATCH echo, and the list, so the 0 is not silent. It is not a cost key and stays visible when costs are OFF.
- Inactive lines are never in force (as before).

## What re-prices what
- The **stored** `DrillReport.billableAmount` is written only by create and edit. A later rate-card edit never changes it (tested). Editing the report (date, lines, metres) re-prices it with the rate in force on the report's date. A PATCH that omits `billableLines` keeps the stored lines and prices those.
- The **list** shows that stored amount. It recomputes only when nothing is stored (legacy rows that were never priced). An in-place rate-card edit therefore no longer changes the list.

## Responses and redaction
Money in the list, stats, POST echo and PATCH echo is redacted exactly as before by `redactCostFields` when costs are OFF for the role (`test-mc-live-pricing-db` asserts the Manager's list equals the Admin's list run through `redactCostFields`, and the POST/PATCH/audit responses carry no amounts). The cost toggle (feat/wave2-cost-toggle) is untouched. The audit `after` payload gained `billableBasis` (a cost key, hidden from roles with costs OFF) and `unpriced` (item codes and the before-start flag only, not hidden).

Tests: `scripts/test-billing-live-pricing-lib.ts` (pure), `scripts/test-mc-live-pricing-db.ts` (routes on Postgres).

**Dated rate history.** With several lines per code (`20261204180000_wave2_rate_history`) the rate in force is still exactly one line per code: the latest start wins; see `docs/billing-rate-history.md`.

**Stored amount is the truth (F-P1 / F-P3).** The drilling-report list and the spending summary (totals, trend, per-hole, revenue breakdown) show the STORED `billableAmount`; so do the dashboard, profit, revenue and summary-report routes (`withStoredBillableAmounts` in `src/lib/billing/stored-amounts.ts`, one batched helper: non-zero stored amounts are returned as they are with no extra query; the legacy rule prices only stored-0 rows; cost-toggle redaction in those routes is unchanged). Inactive rate lines (a removed code) never price anything. Still reading the raw column: forecasting, alerts-center, the rigs page and spending drilling-reports `[reportId]`. The only read-time recompute is a legacy never-priced row: stored 0, the report has billable lines, and it is not dated before the project start (`billableAmount` is NOT NULL DEFAULT 0, so "never priced" is 0, not missing). One shared helper (`reportBillableAmount` / `shouldRecomputeLegacyAmount` in `src/lib/billing/report-billable.ts`). The spending summary prices a legacy row only when one project is in scope. The revenue breakdown is built from the stored amounts: when a report's stored amount differs from lines x rate (an edit after pricing, or a rate change since), the stored amount is spread over that report's own lines in proportion to their value at the rate in force on the date (exact to the cent), so the row shows the rate actually billed (revenue / quantity), never a re-priced one. A `STORED_ADJUSTMENT` row appears only when nothing can carry a stored amount (a contract-fallback report with no billable lines, or lines the card cannot match), so the breakdown always adds up to the total.
