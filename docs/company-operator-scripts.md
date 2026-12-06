# Operator company scripts

Local CLI helpers for company operations. Both call `assertLocalDb` (`scripts/lib/assert-local-db.ts`) before they connect, so they refuse production-shaped environments and never print the database URL or credentials.

**Running these scripts against production needs Jason's approval.**

## suspend-company

Sets a company to `SUSPENDED` (`lockedReason` `MANUAL`) and writes an `AuditLog` row (`company_suspended`) with the required reason. Members of a non-ACTIVE company are already refused by the session check (`company_inactive`); this script does not bump membership `sessionVersion` or revoke sessions, so that existing refusal path is what takes effect.

```
node --import tsx scripts/suspend-company.ts --company <id or code> --reason "<text>"
node --import tsx scripts/suspend-company.ts --company <id or code> --reason "<text>" --apply
```

- `--company`, `--id`, or `--code` is required (company id or login code). `--reason` is required.
- Dry-run is the default. Nothing is written until `--apply`.
- GeoFields (id `cmp_geofields`, code `geofields`) is refused unless you also pass `--force`. `--force` is break-glass only, and a production run still needs Jason's approval. The script prints a note when `--force` is used.
- A company that is already not `ACTIVE` is left unchanged.

## unsuspend-company

Sets a `SUSPENDED` company back to `ACTIVE` and writes an `AuditLog` row (`company_unsuspended`) with the required reason. A manual lock is cleared. When `ENABLE_COMPANY_PLANS` is on, a `NON_PAYMENT` lock is restored only if payment has lapsed. An expired trial stays read-only from `trialEndsAt` and is not labelled as a payment lock. The CLI says whether it restored the non-payment lock or cleared the manual lock. `mark-paid` still never unsuspends a company. The script does not bump membership `sessionVersion` or revoke sessions, so any session issued before the suspension works again after unsuspend. That is intentional: document it when you unsuspend, and get Jason's approval for a production run.

```
node --import tsx scripts/unsuspend-company.ts --company <id or code> --reason "<text>"
node --import tsx scripts/unsuspend-company.ts --company <id or code> --reason "<text>" --apply
```

- `--company`, `--id`, or `--code` is required (company id or login code). `--reason` is required.
- Dry-run is the default. Nothing is written until `--apply`.
- GeoFields (id `cmp_geofields`, code `geofields`) is refused unless you also pass `--force`. `--force` is break-glass only, and a production run still needs Jason's approval.
- A company that is not `SUSPENDED` is left unchanged.

## mark-company-paid

Marks a company paid or unpaid (`scripts/mark-company-paid.ts`). Dry-run until `--apply`. This never unsuspends a company, and it refuses `OFFBOARDING` and `DELETED` companies. Running against production needs Jason's approval.

When the company is (or was) on the complimentary Pilot plan, `--plan` is required and must be one of `starter`, `professional`, or `business` (from the plans catalog). `--plan pilot` and a missing code are refused, and the company is never left on `planCode` `pilot`. A company already on a paid plan can be marked paid without repeating the code. A dry-run uses the same refusals as `--apply` and writes nothing.

```
node --import tsx scripts/mark-company-paid.ts --company <id or code> --plan starter
node --import tsx scripts/mark-company-paid.ts --company <id or code> --plan professional --apply
node --import tsx scripts/mark-company-paid.ts --company <id or code> --unpaid --apply
```

## companies-created-per-day

Read-only listing of companies whose `createdAt` falls in the last N days (default 1). The helper and CLI only use `findMany` / SELECT; they do not write.

```
node --import tsx scripts/companies-created-per-day.ts
node --import tsx scripts/companies-created-per-day.ts --days 7
```

A production run needs Jason's approval, the same as `suspend-company`.
