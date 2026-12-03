# Multi-company migrations: run and rollback

Phase 1 adds five migrations and phase 2 adds more, applied in order by `prisma migrate deploy`. None has been applied to a real database. Every production migration needs Jason's approval on the day.

| Migration | What | Locks |
|---|---|---|
| `20261203100000_mc_company_expand` (A) | `Company` table and company #1; nullable `companyId`, FK and `(companyId, id)` unique on 42 tables | brief `ACCESS EXCLUSIVE` per table (metadata plus index builds) |
| `20261203100100_mc_company_backfill_not_null` (B1) | Backfills `companyId` to `cmp_geofields`; sets NOT NULL and the transitional default | `ROW EXCLUSIVE` while updating, then a scan under `ACCESS EXCLUSIVE` for each `SET NOT NULL` |
| `20261203100200_mc_composite_tenant_fks` (B2) | 102 composite `cfk_*` FKs, `NOT VALID` (no scan) | brief `SHARE ROW EXCLUSIVE` on child and parent |
| `20261203100300_mc_validate_composite_tenant_fks` (B3) | `VALIDATE CONSTRAINT` for each `cfk_*`, in its own transaction | `SHARE UPDATE EXCLUSIVE`; reads and writes continue |
| `20261203100400_mc_company_scoped_uniques` (C) | Business uniques become `(companyId, x)` (email, rigCode, serialNumber, invoiceNumber, sku, requestCode, client/supplier/location names, alertKey, Mechanic email); new indexes first, then old ones dropped; `AppSetting` primary key becomes `(companyId, key)` | `SHARE` per table while each index builds (writes wait, small tables); brief `ACCESS EXCLUSIVE` for the drops and the AppSetting PK swap |
| `20261203100500_mc_drop_company_default` (D, phase 2) | Drops the transitional `companyId` default on the 42 tenant tables; inserts must name the company (the scoped client stamps it) | brief `ACCESS EXCLUSIVE` per table, metadata only |
| `20261203100600_mc_user_session_version` (E, phase 2) | `User.sessionVersion INTEGER NOT NULL DEFAULT 1` (carried in the session; bumped on role, active or password change) | brief `ACCESS EXCLUSIVE` on `User`, metadata only |
| `20261203100700_mc_company_leading_indexes` (F, phase 2) | 47 indexes that start with `companyId` (spec 1.1, the ones no existing index covers); the three company-less `AuditLog` indexes are replaced | `SHARE` per table while each index builds (reads continue, writes wait; small tables) |

Each file starts with `SET LOCAL lock_timeout = '5s'` and a `statement_timeout`. If a long query holds a lock, the migration fails after about 5 seconds and rolls back instead of queueing every other query behind it. All of them are safe to run again.

## If a migration fails on the lock timeout
1. Prisma marks it failed and refuses further deploys (P3009).
2. Wait for a quiet moment, then run `npx prisma migrate resolve --rolled-back <migration_name>` (the failed file was rolled back as a whole).
3. Run `npm run db:migrate:deploy` again.

`scripts/test-mc-migration-backfill.ts` rehearses exactly this on a disposable DB.

## Before production
- Rehearse on a Neon branch of production (Jason approves), and record row counts and timings.
- Take a Neon branch or restore point right before B1. The free-tier restore window is 6 hours.

## Rollback
The rollback SQL lives in `prisma/rollback/<migration>.down.sql`, outside `prisma/migrations` so Prisma never runs it. Run the files **newest first**:

```bash
npx prisma db execute --file prisma/rollback/<migration>.down.sql --url "$DATABASE_URL"
```

Each down file:
- removes its `_prisma_migrations` row, so the migration can be applied again later;
- keeps every data row;
- is safe to re-run.

The order:
0. F: puts the three `AuditLog` indexes back and drops the company-leading ones.
0. E: drops `User.sessionVersion` (roll the code back first; it reads the column).
0. D: puts the transitional default back (only while company #1 is the only company).
1. C: global uniques and the `AppSetting(key)` PK back. **Fails (changes nothing useful) once two companies share a value**; after company #2 exists, C cannot be rolled back without first renaming duplicates.
2. B3: nothing to undo.
3. B2: drop the `cfk_*` FKs.
4. B1: drop the default and NOT NULL.
5. A: drop the `companyId` columns, `Company` and its enums.

Code that already depends on `companyId` must be rolled back first. The test applies every down file and checks the pre-multi-company shape and the row counts.

## Never drop the `cfk_*` FKs by accident
Prisma cannot express the composite FKs, so `prisma migrate dev` / `migrate diff` will propose `DROP CONSTRAINT "cfk_..."`. Never keep those lines in a new migration. `npm run arch:guard`, part of `quality:static`, fails in two cases:
- a later migration drops a `cfk_*`;
- B2's list differs from the tenant relations in `schema.prisma`.
