-- Rollback of 20261206153000_post_launch_setup_standby_billing (roll the code back first). Drops the check and the two DrillReport columns: the recorded set-up hours and the
-- stored REVIEW flags are LOST (the stored billableAmount of every report stays as priced; the SETUP_HOURS lines stay in DrillReportBillableLine). Safe to re-run.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
ALTER TABLE "DrillReport" DROP CONSTRAINT IF EXISTS "DrillReport_setupHours_check";
ALTER TABLE "DrillReport" DROP COLUMN IF EXISTS "billingReview";
ALTER TABLE "DrillReport" DROP COLUMN IF EXISTS "setupHours";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261206153000_post_launch_setup_standby_billing';
COMMIT;
