-- Wave 2, dec4 spec §2: dated rate history. The deferred "contract" step of the billing feed (20261204150000 kept the old unique and said dropping it was
-- a later contract step). After this a project can hold several ProjectBillingRateItem lines for ONE item code, one per effectiveFrom, and the rate in
-- force on a date picks exactly one of them (latest start wins; see src/lib/billing/summary-billable.ts ratesInForce).
--
--   1. New partial unique "ProjectBillingRateItem_project_item_start_key" on (projectId, itemCode) WHERE effectiveFrom IS NULL: at most ONE
--      "from the project start" line per code. (A plain unique on (projectId, itemCode, effectiveFrom) cannot do this: NULLs are distinct.)
--   2. The unique on (projectId, itemCode, effectiveFrom) is kept (it exists since 20261204150000; IF NOT EXISTS keeps a fresh or re-run database safe):
--      one line per code per start date.
--   3. The old unique on (projectId, itemCode) is dropped, AFTER the new one exists, so the table is never without a uniqueness rule for undated lines.
--
-- CONTRACT STEP: this file lives in prisma/contract-migrations/, so the pre-deploy `prisma migrate deploy` never applies it. scripts/migrate-contract.ts applies it
-- (after 100300 and 100500, in that order) from the deployed tree AFTER the rate-history code is live. The new code works on the old schema (it only fails to ADD a second
-- line for a code, with a clear refusal, until this ran); the old code works on the new schema: nothing reads or writes by the old key (no upsert / findUnique on it),
-- and the old code only ever inserts one undated line per code, which the new rules allow. Existing rows are not rewritten; existing data already satisfies
-- the new indexes (it satisfied the stricter old one).
-- Locks: ProjectBillingRateItem is a small table (rate lines, tens per project). The CREATE UNIQUE INDEX holds a SHARE lock while it builds (reads
-- continue, writes wait), the DROP INDEX a brief ACCESS EXCLUSIVE (metadata only); lock_timeout makes it fail fast rather than queue behind a long
-- query. No other table is touched; no cfk_* is created or dropped; no tenant column is changed.
-- Safe to re-run. Rollback: prisma/rollback/20261204180000_wave2_rate_history.down.sql
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE UNIQUE INDEX IF NOT EXISTS "ProjectBillingRateItem_project_item_start_key"
  ON "ProjectBillingRateItem"("projectId", "itemCode") WHERE "effectiveFrom" IS NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "ProjectBillingRateItem_projectId_itemCode_effectiveFrom_key"
  ON "ProjectBillingRateItem"("projectId", "itemCode", "effectiveFrom");

-- Prisma creates @@unique as a unique INDEX; the constraint branch only guards a database where someone made it a table constraint.
DO $$ BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ProjectBillingRateItem_projectId_itemCode_key' AND conrelid = 'public."ProjectBillingRateItem"'::regclass) THEN
    ALTER TABLE "ProjectBillingRateItem" DROP CONSTRAINT "ProjectBillingRateItem_projectId_itemCode_key";
  END IF;
END $$;
DROP INDEX IF EXISTS "ProjectBillingRateItem_projectId_itemCode_key";
