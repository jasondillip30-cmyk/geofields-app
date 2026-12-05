# Multi-company migrations: run and rollback

Phase 1 adds five migrations and phase 2 adds more. All but three are applied in order by `prisma migrate deploy` (the **pre-deploy** step). The other three, B3 (`100300`), D (`100500`) and the Wave 2 dated rate history (`20261204180000`), are the **contract step**: they ship with Wave 1 but run only AFTER the new app is live and smoked, through `scripts/migrate-contract.ts`. None has been applied to a real database. Every production migration needs Jason's approval on the day.

## Contract step (100300 and 100500): how they are kept out of the pre-deploy
`20261203100300_mc_validate_composite_tenant_fks` and `20261203100500_mc_drop_company_default` live in `prisma/contract-migrations/`, **outside** `prisma/migrations`. `prisma migrate deploy` reads only `prisma/migrations`, so the pre-deploy command can never apply them, whatever flags anyone passes. That matters most for 100500: the live app (`bfb2bde`) inserts without `companyId` and relies on the default, so old code plus 100500 fails every write with 23502.

`npm run db:migrate:contract` (`scripts/migrate-contract.ts`, logic in `scripts/lib/contract-migrations.ts`) is the only way to apply them. It fails closed:
- no flag means a read-only gate check; nothing is written without `--apply`; unknown or conflicting options are refused;
- a remote database needs `GEOFIELDS_PROD_DB_HOSTS` to list its host, `--allow-production`, and `--confirm-new-app-live-and-smoked`. That confirm flag is **Jason's own attestation after the post-deploy smoke** (launch step 4); the smoke result goes into the run record. Do not pass it otherwise. A pooled (`-pooler`) host is refused; use the unpooled URL;
- the contract dir must hold exactly the three reviewed files (sha256 pinned), and neither may be in `prisma/migrations`;
- read-only gates run first, inside a READ ONLY transaction: **G0** no failed unresolved migration row; **P** every `prisma/migrations` entry is already applied (the pre-deploy ran); **G3** every `User.accountId` is set; **G1** 106 `cfk_*` FKs and, for 100300, no child row without its same-company parent; **G2** exactly one company (`cmp_geofields`), the 42 tenant `companyId` columns NOT NULL with the default still in place, and no row of another company. Any failure refuses (exit 1) and writes nothing;
- it then runs `prisma migrate deploy` on a temporary tree (`prisma/migrations` plus the contract dir), so Prisma records the rows normally, 100300 first, then 100500, then the rate-history step, and re-checks the gates (0 unvalidated `cfk_*`, 0 defaults, NOT NULL kept). Applying them is "out of order" for Prisma (100600+ are already applied); that works and is tested;
- a later plain `prisma migrate deploy` is unaffected by the two extra history rows.

The pre-deploy command cannot apply 100300 or 100500 (they are not in `prisma/migrations`). The two documents use one canonical pair — do not mix them up:

- **Copy / practice:** `npm run db:migrate:deploy`
  This runs the CLI prod-host guard, then `node --import tsx scripts/migrate-contract.ts --assert-excluded`, then `prisma migrate deploy`. It **refuses** any host listed in `GEOFIELDS_PROD_DB_HOSTS` (and a remote host if that variable is unset). Use it on a local Postgres, or on a remote copy whose host is not in the list.
- **Production:** `node --import tsx scripts/migrate-contract.ts --assert-excluded && npx prisma migrate deploy`
  Do **not** run `npm run db:migrate:deploy` on production: that script's host guard would refuse the prod host once it is listed in `GEOFIELDS_PROD_DB_HOSTS`, and that list must be set for the backfill and the contract step. The exclusion check is the same `--assert-excluded`; the directories themselves are the real exclusion, so this cannot apply 100300 or 100500.

Preview deploys (`vercel-build`) run only the plain deploy, so a Preview database keeps the default; its seed already passes `companyId`.

### Wave 1 launch order
The window is Sun 13 Dec 2026, 3 PM America/Chicago (CST). That is about **midnight Mon 14 Dec in Tanzania (EAT)**, so it is a quiet window *if staff are there; Jason confirms*.

1. **Snapshot, dump, restore proof, and the 6-hour Neon clock** (Jason approves any live read of prod). Take a Neon branch/snapshot and a `pg_dump` in the same hour. Prove the dump restores on a copy (record restore time — that is the rollback RTO — and compare per-table row counts, counts only, with prod's). Write down when the 6-hour Neon history window started: the live window **plus** a dump-restore rollback must fit well inside it (practice target: the whole window under 2 hours, with a 2x margin). Keep the dump for the real rollback test. Placeholders only; never log a URL or an email.
2. Gates 0 and 1 (H3 closed, `GEOFIELDS_PROD_DB_HOSTS` set, snapshot and dump verified). `prisma migrate resolve --applied` for any of the first 14 missing, one by one, then **pre-deploy** on the unpooled URL: `npm run db:migrate:deploy` on a practice copy; on production, `node --import tsx scripts/migrate-contract.ts --assert-excluded && npx prisma migrate deploy`. This never applies 100300 or 100500.
3. Accounts backfill: `scripts/backfill-accounts.ts --preflight --allow-production`, then `--allow-production --verify-active-staff`, then the same again (idempotent).
4. Deploy the new app (this signs everyone out: the `AUTH_SECRET` rotation). Smoke. Record the smoke result.
5. Gate G2, then the **contract step** on the unpooled URL at a quiet moment: `npm run db:migrate:contract -- --allow-production` (gates only), then `npm run db:migrate:contract -- --apply --allow-production --confirm-new-app-live-and-smoked`. The confirm flag is **Jason's own sign-off after the step 4 smoke**; the smoke result goes into the run record. Do not pass the flag before that.
6. Post-100500 smoke: daily report, expense, request, inventory movement, safety incident, invite and join-link signup. Any 23502 from the **new** app is a stop: see Rollback below.
7. Only then open staff sign-in. The Wave 2 import comes later and must pass `companyId` explicitly.

**Practice `--apply` (S1).** Prefer **local Postgres** (no production flags). For a separate Neon project copy, in that shell only, set `GEOFIELDS_PROD_DB_HOSTS` to **that copy's host only**, never the prod host, never a host from a Vercel env, and never write it into Vercel. A clean shell should have only `DATABASE_URL` (unpooled) plus that variable. Note: `npm run db:migrate:deploy` *refuses* a host that is in `GEOFIELDS_PROD_DB_HOSTS`, so on a remote copy set the variable to the copy's host only when you reach the contract step, not during pre-deploy. The practice run is never Preview, never prod, and not approval for any live step on Dec 13.

**Scout: apply the contract step to a suite / scratch DB (S2).** In-repo, after a plain `prisma migrate deploy` (which leaves the default in place), on a **local** disposable Postgres:

```bash
DATABASE_URL='postgresql://USER@127.0.0.1:PORT/DATABASE' npm run db:migrate:contract -- --apply
```

No production flags on a local host. (The 143/143 "no default" suite run also used `CONTRACT=1` in the out-of-repo harness `/workspace/mc-forge-notes/fresh-db.sh`, which runs the same command.)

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
2. Wait for a quiet moment, then run `npx prisma migrate resolve --rolled-back <migration_name>` for **whichever** migration failed (100300 or 100500; a failed 100300 row blocks 100500 until it is resolved). The failed file was rolled back as a whole.
3. Re-run the **same kind of command that failed**: a regular pre-deploy migration on a practice copy is `npm run db:migrate:deploy`; a regular pre-deploy migration on production is `node --import tsx scripts/migrate-contract.ts --assert-excluded && npx prisma migrate deploy`; 100300 or 100500 is `npm run db:migrate:contract -- --apply` (add `--allow-production --confirm-new-app-live-and-smoked` on a remote / prod host). The gates run again first.

`resolve --rolled-back` leaves the failed row as history; the re-run adds a new row. A failed 100500 rolls back as a whole (every default stays); 100300 may already be applied, which is fine, or may itself be the failed row, in which case resolve that name and re-run.

`scripts/test-mc-migration-backfill.ts` rehearses this on a disposable DB; `scripts/test-mc-contract-migrations.ts` rehearses the contract step (gates, order, lock timeout for **both** 100300 and 100500, down files, re-apply).

## Before production
- Rehearse the full sequence on a **local Postgres** restore of a same-day dump, or a **separate Neon project** (never Preview, never prod). Jason approves any live read of prod used to take the dump. Record row counts and timings.
- Take the Neon branch/snapshot and the `pg_dump` in the same hour, prove the dump restores on a copy, and write down the 6-hour Neon history clock. The live window plus a dump-restore rollback must fit well inside those 6 hours.

## Rollback
The rollback SQL lives in `prisma/rollback/<migration>.down.sql`, outside `prisma/migrations` so Prisma never runs it. Run the files **newest first**:

```bash
# prisma db execute has no host guard. First run the contract check (it prints a masked
# target only, never the URL) and confirm it is the intended database, then:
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

**App rollback and the point of no return.** If the post-100500 smoke fails, or the new app writes 23502, and **no invite has been accepted yet:** run `prisma/rollback/20261203100500_mc_drop_company_default.down.sql` (after the masked-host check above), then redeploy `bfb2bde`. A **fresh** redeploy of `bfb2bde` takes the **new** `AUTH_SECRET` (everyone stays signed out). A Vercel **instant rollback** keeps the **old** `AUTH_SECRET`. After the **first accepted invite**, do not roll the app back: **forward-fix only**.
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

## After the window (S5, post-window task) and Wave 2 notes
Until the three contract directories are moved into `prisma/migrations`, `schema.prisma` has no `companyId` default but `prisma/migrations` still ends with one. `prisma migrate dev` / `migrate diff` will also propose `ALTER COLUMN "companyId" DROP DEFAULT` on the 42 tenant tables. Wave 2 authors must not keep those lines (same rule as the `cfk_*` drops).

**S5, after the Dec 13 window passes and Jason agrees:** `git mv` the three directories into `prisma/migrations` in one change (same bytes, same checksum), and remove the runner's sha256 pins and the `--assert-excluded` check in the same change. Until then, leave the dirs where they are. Put this in the Wave 2 brief.

**S6:** `EXPECTED_CFK_COUNT = 106` in `scripts/lib/contract-migrations.ts` is a pinned total (102 from 100200 + 4 from the accounts expand). If a migration adds a `cfk_*` to a table that exists before the contract step, update that constant with intent, or the contract gates fail. A table created after the contract step (Wave 2: `DrillingSummary`, 2 cfk rows) is listed in `POST_CONTRACT_CFK_TABLES` instead, so the gate counts the same 106 whether that migration ran before or after the contract step. The exclusion is by owning table in the current schema (`conrelid` / `pg_class` / `current_schema`), not by a constraint-name LIKE (Sentinel SF1): a spoof `cfk_DrillingSummary_*` on a contract-step table is still counted.

### Wave 2 ordering: dated rate history (`20261204180000_wave2_rate_history`) — a CONTRACT step
This is the contract step the billing feed (`20261204150000`) deferred: a project may hold several `ProjectBillingRateItem` lines for one item code, one per `effectiveFrom`.
- **Where it runs.** It lives in `prisma/contract-migrations/` (moved there with `git mv`, same bytes) and is the **third pinned contract migration**, ordered **after** 100300 and 100500: `scripts/lib/contract-migrations.ts` pins it as `RATE_HISTORY` (sha256 `c2da40e7...2745a`). `prisma migrate deploy` (the pre-deploy) never applies it. `scripts/migrate-contract.ts --apply` runs it from the **deployed tree after the new rate-history code is live** (the same gates, the same prod-host/`--confirm-new-app-live-and-smoked` rules as 100300/100500). The runner builds its temp tree from `prisma/migrations` plus the contract dir, so the rows are recorded in timestamp order: 100300, 100500, then this one. It adds no `cfk_*` and no tenant table, so the gates are unchanged (G1 still 106 `cfk_*`, G2 still 42 tenant `companyId` columns NOT NULL, `test-mc-cfk-static-guard` 109, `test-mc-tenant-schema-guard` 47). Do not edit the file: the pin would fail closed.
- **What it does.** (1) Creates the partial unique `ProjectBillingRateItem_project_item_start_key` on `(projectId, itemCode) WHERE "effectiveFrom" IS NULL` (at most one "from the project start" line per code; the plain 3-column unique cannot do this because NULLs are distinct). (2) Keeps the unique on `(projectId, itemCode, effectiveFrom)` (one line per code per start date). (3) Drops the old unique `(projectId, itemCode)` **last**, so the table is never without a uniqueness rule for undated lines.
- **Re-run safe.** `IF NOT EXISTS` / `IF EXISTS` throughout; running the file twice changes nothing. No row is read or rewritten; existing data already satisfies the new indexes (it satisfied the stricter old one).
- **Locks.** `ProjectBillingRateItem` is a small table (tens of lines per project). `CREATE UNIQUE INDEX` holds a SHARE lock while it builds (reads continue, writes wait), `DROP INDEX` a brief ACCESS EXCLUSIVE (metadata only); `lock_timeout = 5s` makes it fail fast instead of queueing. No other table is locked. If it fails on the timeout, follow "If a migration fails on the lock timeout" above and re-run.
- **Both directions are safe (that is why it can run after the code is live).** Old code, new schema: the earlier code never reads or writes by the old key and only inserts one undated line per code, which the new rules allow. New code, old schema (the window before the contract step): the app, pricing, setup and the card helper work with one line per code; the only thing that needs the new unique is a SECOND dated line for a code, and the M2 import refuses that up front with "a second dated line for an item code needs the rate-history contract step ... Nothing was written." instead of a raw unique error. Nothing else depends on the order.
- **Never keep these drift lines.** Prisma cannot express the partial unique. `prisma migrate dev` / `migrate diff` will propose `DROP INDEX "ProjectBillingRateItem_project_item_start_key"` (and may propose recreating the old unique): do not keep either (same rule as the `cfk_*` drops).
- **Rollback.** `prisma/rollback/20261204180000_wave2_rate_history.down.sql` (roll the rate-history code back first; it is safe in any order with the other down files). It keeps ONE line per code (in force today, else latest started, else earliest future) and **moves** every other line into `"ProjectBillingRateItemHistoryArchive"` (same columns plus `archivedAt`), then rebuilds the old unique, drops the partial unique and deletes the `_prisma_migrations` row. Nothing is lost; no stored report or summary amount is touched. Re-applying the migration later does not restore the archived lines automatically (copy them back by hand if wanted).
- **Overlap rule (for the code that reads the table).** In force on D = active, `effectiveFrom <= D` (NULL = project start) and `effectiveTo` NULL or `>= D`. Several in force: the **latest start wins**; on a start-day tie, the explicit date beats NULL. See `docs/billing-rate-history.md`.
