# Safety hours worked and LTIFR / TRIFR

Hours worked are the denominator for the two injury-frequency rates on the safety screen.

## Rates
- LTIFR = lost-time injuries x 1,000,000 / hours worked.
- TRIFR = recordable injuries x 1,000,000 / hours worked.
- Lost time counts reviewed incidents whose confirmed impact is LOST_TIME or FATALITY. Recordable also counts INJURY.
  UNKNOWN, FIRST_AID, NO_INJURY and unreviewed incidents never count.
- Incidents are counted once each by `occurredAt` (UTC dates, end day inclusive) for the current company, and for the project when the figure is project-scoped.
- Math is exact (BigInt, rounded half-up to 2 decimal places). Zero, missing or invalid hours show `n/a`, never 0 or infinity.

## Manual entry (first source)
`SafetyHoursWorked` (tenant table): one figure per company-wide period (`projectId` null) and one per project and period, with the hours (> 0, 2 decimal places), a note, a version and the user who entered it. Replacing a figure bumps the version. Enter, change and delete are audited in the same transaction (module `safety-hours`, entity `SafetyHoursWorked`, with before and after).
The period must match exactly; periods are not merged and overlaps are not rejected.

Access: Admin or an active Manager flagged as a safety reviewer. Everyone else gets 403.

API (`/api/safety-incidents/`): `hours` GET (list), PUT (upsert), DELETE `?id=`; `rates` GET `?from&to&projectId`.
Period years must be 2000–2100 on PUT and `/rates`. A non-string `projectId` is 400 (it is not treated as company-wide). A no-op replace does not bump the version or write an audit row. Concurrent replaces use a version-conditional update (409 if the row changed). A second DELETE of the same figure is 404, not 500.

## Automatic sources (hooks only)
`src/lib/safety/hours-sources.ts` declares `HOURS_SOURCES` (MANUAL, TIMESHEET, CREW_HOURS) and an `AutoHoursProvider` interface. No provider is registered, so no data is pulled. A saved manual figure always wins; otherwise a registered provider is used; otherwise rates show `n/a` with "Hours needed".

## Migration
`20261204170000_wave2_safety_hours` is additive (new table, partial unique indexes, CHECKs, one composite tenant FK). Rollback: `prisma/rollback/20261204170000_wave2_safety_hours.down.sql`.

## Hours and rates screen
`/safety-incidents/hours` (also linked from the safety incidents page and the sidebar, only in workspace modes that already show Safety Incidents).
Everyone who can open the safety area can look up LTIFR and TRIFR for a period and scope; missing hours show `n/a`.
Enter, replace and delete stay with an Admin or an active safety reviewer. The server enforces that; the screen hides the editor until `/rates` returns `canManageHours: true`. Delete asks for confirmation. Validation, 403 and 409 messages from the API are shown on the page.
