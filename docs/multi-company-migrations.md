# Multi-company migrations: run and rollback

Phase 1 adds five migrations and phase 2 adds more. All but two are applied in order by `prisma migrate deploy` (the **pre-deploy** step). The other two, B3 (`100300`) and D (`100500`), are the **contract step**: they ship with Wave 1 but run only AFTER the new app is live and smoked, through `scripts/migrate-contract.ts`. None has been applied to a real database. Every production migration needs Jason's approval on the day.

## Contract step (100300 and 100500): how they are kept out of the pre-deploy
`20261203100300_mc_validate_composite_tenant_fks` and `20261203100500_mc_drop_company_default` live in `prisma/contract-migrations/`, **outside** `prisma/migrations`. `prisma migrate deploy` reads only `prisma/migrations`, so the pre-deploy command can never apply them, whatever flags anyone passes. That matters most for 100500: the live app (`bfb2bde`) inserts without `companyId` and relies on the default, so old code plus 100500 fails every write with 23502.

`npm run db:migrate:contract` (`scripts/migrate-contract.ts`, logic in `scripts/lib/contract-migrations.ts`) is the only way to apply them. It fails closed:
- no flag means a read-only gate check; nothing is written without `--apply`; unknown or conflicting options are refused;
- a remote database needs `GEOFIELDS_PROD_DB_HOSTS` to list its host, `--allow-production`, and `--confirm-new-app-live-and-smoked` (pass that only after the new app is live, smoke is green and gate G2 is green); a pooled (`-pooler`) host is refused, use the unpooled URL;
- the contract dir must hold exactly the two reviewed files (sha256 pinned), and neither may be in `prisma/migrations`;
- read-only gates run first, inside a READ ONLY transaction: **G0** no failed unresolved migration row; **P** every `prisma/migrations` entry is already applied (the pre-deploy ran); **G3** every `User.accountId` is set; **G1** 106 `cfk_*` FKs and, for 100300, no child row without its same-company parent; **G2** exactly one company (`cmp_geofields`), the 42 tenant `companyId` columns NOT NULL with the default still in place, and no row of another company. Any failure refuses (exit 1) and writes nothing;
- it then runs `prisma migrate deploy` on a temporary tree (`prisma/migrations` plus the contract dir), so Prisma records both rows normally, 100300 first, and re-checks the gates (0 unvalidated `cfk_*`, 0 defaults, NOT NULL kept). Applying them is "out of order" for Prisma (100600+ are already applied); that works and is tested;
- a later plain `prisma migrate deploy` is unaffected by the two extra history rows.

`npm run db:migrate:deploy` also runs `migrate-contract.ts --assert-excluded` first and refuses if either migration was moved into `prisma/migrations`. After Wave 1 is stable, the two directories may be `git mv`ed into `prisma/migrations` (same bytes, same checksum; update `scripts/lib/contract-migrations.ts` and the tests in the same change). Preview deploys (`vercel-build`) run only the plain deploy, so a Preview database keeps the default; its seed passes `companyId` explicitly.

### Wave 1 launch order
1. Gates 0 and 1 (H3 closed, `GEOFIELDS_PROD_DB_HOSTS` set, snapshot and dump verified).
2. `prisma migrate resolve --applied` for any of the first 14 missing, then **pre-deploy**: `npx prisma migrate deploy` (unpooled URL). This never applies 100300 or 100500.
3. Accounts backfill: `scripts/backfill-accounts.ts --preflight --allow-production`, then `--allow-production --verify-active-staff`, then the same again (idempotent).
4. Deploy the new app (this signs everyone out: the `AUTH_SECRET` rotation). Smoke.
5. Gate G2, then the **contract step** on the unpooled URL at a quiet moment: `npm run db:migrate:contract -- --allow-production` (gates only), then `npm run db:migrate:contract -- --apply --allow-production --confirm-new-app-live-and-smoked`.
6. Post-100500 smoke: daily report, expense, request, inventory movement, safety incident, invite and join-link signup. Any 23502: run `prisma/rollback/20261203100500_mc_drop_company_default.down.sql` at once.
7. Only then open staff sign-in. The Wave 2 import comes later and must pass `companyId` explicitly.

| Migration | What | Locks |
|---|---|---|
| `20261203100000_mc_company_expand` (A) | `Company` table and company #1; nullable `companyId`, FK and `(companyId, id)` unique on 42 tables | brief `ACCESS EXCLUSIVE` per table (metadata plus index builds) |
| `20261203100100_mc_company_backfill_not_null` (B1) | Backfills `companyId` to `cmp_geofields`; sets NOT NULL and the transitional default | `ROW EXCLUSIVE` while updating, then a scan under `ACCESS EXCLUSIVE` for each `SET NOT NULL` |
| `20261203100200_mc_composite_tenant_fks` (B2) | 102 composite `cfk_*` FKs, `NOT VALID` (no scan) | brief `SHARE ROW EXCLUSIVE` on child and parent |
| `20261203100300_mc_validate_composite_tenant_fks` (B3, **contract step**) | `VALIDATE CONSTRAINT` for each `cfk_*`, in its own transaction | `SHARE UPDATE EXCLUSIVE`; reads and writes continue |
| `20261203100400_mc_company_scoped_uniques` (C) | Business uniques become `(companyId, x)` (email, rigCode, serialNumber, invoiceNumber, sku, requestCode, client/supplier/location names, alertKey, Mechanic email); new indexes first, then old ones dropped; `AppSetting` primary key becomes `(companyId, key)` | `SHARE` per table while each index builds (writes wait, small tables); brief `ACCESS EXCLUSIVE` for the drops and the AppSetting PK swap |
| `20261203100500_mc_drop_company_default` (D, phase 2, **contract step**) | Drops the transitional `companyId` default on the 42 tenant tables; inserts must name the company (the scoped client stamps it) | brief `ACCESS EXCLUSIVE` per table, metadata only |
| `20261203100600_mc_user_session_version` (E, phase 2) | `User.sessionVersion INTEGER NOT NULL DEFAULT 1` (carried in the session; bumped on role, active or password change) | brief `ACCESS EXCLUSIVE` on `User`, metadata only |
| `20261203100700_mc_company_leading_indexes` (F, phase 2) | 47 indexes that start with `companyId` (spec 1.1, the ones no existing index covers); the three company-less `AuditLog` indexes are replaced | `SHARE` per table while each index builds (reads continue, writes wait; small tables) |

Each file starts with `SET LOCAL lock_timeout = '5s'` and a `statement_timeout`. If a long query holds a lock, the migration fails after about 5 seconds and rolls back instead of queueing every other query behind it. All of them are safe to run again.

## If a migration fails on the lock timeout
1. Prisma marks it failed and refuses further deploys (P3009).
2. Wait for a quiet moment, then run `npx prisma migrate resolve --rolled-back <migration_name>` (the failed file was rolled back as a whole).
3. Run `npm run db:migrate:deploy` again (for 100500 or 100300, which are in the contract dir: `npm run db:migrate:contract -- --apply --allow-production --confirm-new-app-live-and-smoked`; the gates run again first).

`resolve --rolled-back` leaves the failed row as history; the re-run adds a new row. A failed 100500 rolls back as a whole (every default stays); 100300 may already be applied, which is fine.

`scripts/test-mc-migration-backfill.ts` rehearses this on a disposable DB; `scripts/test-mc-contract-migrations.ts` rehearses the contract step (gates, order, lock timeout, down files, re-apply).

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
0. D: puts the transitional default back (only while company #1 is the only company; run it at once if the post-100500 smoke shows a 23502).
1. C: global uniques and the `AppSetting(key)` PK back. **Fails (changes nothing useful) once two companies share a value**; after company #2 exists, C cannot be rolled back without first renaming duplicates.
2. B3: nothing to undo (its down file only deletes its `_prisma_migrations` row).
3. B2: drop the `cfk_*` FKs.
4. B1: drop the default and NOT NULL.
5. A: drop the `companyId` columns, `Company` and its enums.

Code that already depends on `companyId` must be rolled back first. The test applies every down file and checks the pre-multi-company shape and the row counts.

## Never drop the `cfk_*` FKs by accident
Prisma cannot express the composite FKs, so `prisma migrate dev` / `migrate diff` will propose `DROP CONSTRAINT "cfk_..."`. Never keep those lines in a new migration. `npm run arch:guard`, part of `quality:static`, fails in two cases:
- a later migration drops a `cfk_*`;
- B2's list differs from the tenant relations in `schema.prisma`.
