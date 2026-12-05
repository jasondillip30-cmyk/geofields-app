-- Rollback of 20261204180000_wave2_rate_history (roll the rate-history code back first). Restores the old unique on (projectId, itemCode), which allows ONE
-- line per code. Where history exists, the "current" line per code is KEPT (the one in force today; else the latest that already started; else the
-- earliest future one) and every other line is MOVED, not deleted, into "ProjectBillingRateItemHistoryArchive" (same columns plus archivedAt) so
-- it can be restored by hand after the migration is applied again. Stored report and summary amounts are never touched. Safe to re-run. (The archive table is created only when there is history to move, and is left in place afterwards: it holds data.)
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

-- Only when there IS history to move (a code with more than one line) and the dated columns exist. A database with one line per code (or one where the billing feed
-- rollback already removed effectiveFrom) skips this block, creates no archive table, and goes straight to rebuilding the old unique, so the whole file stays safe to re-run
-- in the all-rollbacks-newest-first order.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'ProjectBillingRateItem' AND column_name = 'effectiveFrom')
     AND EXISTS (SELECT 1 FROM "ProjectBillingRateItem" GROUP BY "projectId", "itemCode" HAVING count(*) > 1) THEN
    EXECUTE 'CREATE TABLE IF NOT EXISTS "ProjectBillingRateItemHistoryArchive" (LIKE "ProjectBillingRateItem" INCLUDING DEFAULTS)';
    EXECUTE 'ALTER TABLE "ProjectBillingRateItemHistoryArchive" ADD COLUMN IF NOT EXISTS "archivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP';
    EXECUTE $q$
      WITH ranked AS (
        SELECT r."id", row_number() OVER (
          PARTITION BY r."projectId", r."itemCode"
          ORDER BY
            (COALESCE(r."effectiveFrom", '-infinity'::date) > CURRENT_DATE) ASC,
            (r."effectiveTo" IS NOT NULL AND r."effectiveTo" < CURRENT_DATE) ASC,
            (CASE WHEN COALESCE(r."effectiveFrom", '-infinity'::date) > CURRENT_DATE THEN r."effectiveFrom" END) ASC NULLS LAST,
            COALESCE(r."effectiveFrom", '-infinity'::date) DESC, r."createdAt" DESC, r."id" DESC
        ) AS rn
        FROM "ProjectBillingRateItem" r
      ), moved AS (
        INSERT INTO "ProjectBillingRateItemHistoryArchive" SELECT t.* FROM "ProjectBillingRateItem" t JOIN ranked k ON k."id" = t."id" WHERE k.rn > 1
        RETURNING "id"
      )
      DELETE FROM "ProjectBillingRateItem" WHERE "id" IN (SELECT "id" FROM moved)
    $q$;
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "ProjectBillingRateItem_projectId_itemCode_key" ON "ProjectBillingRateItem"("projectId", "itemCode");
DROP INDEX IF EXISTS "ProjectBillingRateItem_project_item_start_key";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261204180000_wave2_rate_history';
COMMIT;
