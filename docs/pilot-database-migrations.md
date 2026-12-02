# Pilot database migration runbook

For a rehearsal, use an isolated PostgreSQL copy of the intended target,
including its `_prisma_migrations` table if present. Keep the original backup
intact. Set `DATABASE_URL` explicitly to the copy before running any Prisma
command in this runbook. The hosted Operating Costs rehearsal is recorded below;
repeat preflight checks before any production change.

## Inspect the copy

Run these read-only checks and save their results alongside the rehearsal notes:

```sh
npx prisma migrate status --schema prisma/schema.prisma
npx prisma migrate diff --exit-code --from-schema-datasource prisma/schema.prisma \
  --to-schema-datamodel prisma/schema.prisma
```

The diff exits 2 for a schema difference. Pending migrations can cause
`migrate status` to exit nonzero. Confirm the actual database name, host, schema,
and migration history against the intended starting state before proceeding.

## Choose the matching path

- **Empty database or intact historical migration state.** Rehearse
  `npx prisma migrate deploy --schema prisma/schema.prisma` on the copy.
  The prerequisite migration supplies `InventoryUsageContextType`, and the
  reconciliation migration supplies the missing operational schema.
- **Failed batch migration.** Confirm the failed migration entry and inspect
  the copy for leftover batch tables, enum types, indexes, and data. If the
  failed attempt left no batch artifacts, rehearse
  `npx prisma migrate resolve --rolled-back 20260417120000_inventory_usage_request_batches`
  and then `migrate deploy`. Investigate partial artifacts before choosing a
  recovery procedure.
- **Current schema with no migration history.** If the schema diff is empty,
  rehearse baselining by marking each repository migration applied,
  in directory order, with `npx prisma migrate resolve --applied <migration-name>`.
  Then run `migrate deploy` and confirm there are no pending migrations.
- **Other schema drift or mixed history.** Inspect the exact differences and
  prepare a target-specific reconciliation. Keep any existing applied migration
  records and resolve individual entries only after verifying their effects.

After the rehearsal, rerun both inspection commands. Verify representative
project rates, inventory balances, usage requests, and billing data against
the copy's pre-upgrade values before scheduling a pilot change.

## Verified on disposable PostgreSQL 16

- Fresh deploy applied all five migrations and matched the Prisma schema.
- A database with the three original migrations recorded upgraded successfully.
  It retained a synthetic project rate of 125, stock of 7 units at 475 each, and
  a waiting usage request for 2 units.
- An already-current schema with no history was baselined after an empty diff.
  Deploy then had no pending work and retained a synthetic location.
- The reproduced batch failure left no batch artifacts. Resolving it as rolled
  back and deploying the repaired chain yielded an empty schema diff.

## Operating Costs rollout

The incremental migration from `7dcb2c6` to `37d9237` was rehearsed on
PostgreSQL 16. A synthetic database with all eight previous migrations and
existing records was dumped and restored into a separate local database.
Deploy applied only `20261112140000_project_operating_costs`. Migration status
was current, the schema diff was empty, and a second deploy was a no-op. The
existing project, approved drilling report, approved expense, inventory item,
and pending usage request were identical before and after. The three new
operating-cost tables started empty.

### Hosted rehearsal, 2026-11-12

Vercel project `geofields-app` Production is linked to Neon project
`neon-alizarin-village`, branch `main`, database `neondb`, schema `public`.
An auto-expiring data-and-schema child of `main`,
`geofields-operating-costs-rehearsal`, was upgraded with candidate `dfb8d6e`.
No SQL was run against the production branch.

The copy started with 34 public tables and no `_prisma_migrations` table.
Do not run a blanket `migrate deploy` from this starting state. The verified
sequence on the copy was:

1. Inspect the schema diff. Apply only the four missing operational updates,
   in one transaction, using the checked-in SQL:
   `20261110120000_inventory_shortage_replenishment`,
   `20261111120000_project_operational_closeout`,
   `20261112120000_drilling_approval_consumables`, and
   `20261112130000_inventory_movement_reversals`.
2. Require an empty schema diff against `7dcb2c6` and compare the existing
   record fingerprints. Only then mark its eight migrations as applied in
   directory order. This records the schema effects already present; it
   does not rerun historical SQL.
3. Run `migrate deploy` with the candidate. Only
   `20261112140000_project_operating_costs` should run. Require current
   migration status, no schema diff, unchanged record fingerprints across
   the original 34 tables, and no pending migrations on a second deploy.

The upgraded copy passed a local production-build smoke with synthetic
Admin and Office accounts. Office was denied private operating-cost data;
a confirmed $75 cost matched across Spending, Profit and Reports; reversal
returned Expenses to zero and neither action moved inventory. The child
branch expires automatically. No credentials belong in this runbook.

Before scheduling a release:

1. Confirm the exact Vercel project and environment, database branch and schema,
   and access to a restorable backup or disposable branch. Do not paste
   connection strings or authentication secrets into chat or migration notes.
2. On the isolated copy, inspect the applied migration names, checksums, and
   any failed entries. Compare the schema and follow the matching path above;
   do not assume only the Operating Costs migration is pending.
3. Verify the release candidate preserves the sign-in hardening from
   `ca529e2` (no displayed or prefilled demo credentials). The fix was
   carried forward onto the recovery branch after `37d9237`.
   Verify a named administrator can sign in,
   known demo accounts are disabled or rotated, and private receipt storage
   is configured before switching the pilot to the candidate.
4. Rehearse post-upgrade Operating Costs and financial totals on the copy.
   Apply changes to the hosted target only after a separate rollout decision.
