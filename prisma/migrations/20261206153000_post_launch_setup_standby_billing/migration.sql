-- Folder named 20261206153000 so this expand step applies after launch's later 20261205190000 and 20261205210000 migrations. SQL is otherwise the 75c73e0 post-launch setup/standby billing migration.
-- Post-launch: auto-bill pack / move / set-up hours and standby hours from the daily drilling report. Additive and tenant-neutral: two new columns on "DrillReport"
-- (no new table, no companyId or foreign-key change, so the G1 cfk and G2 tenant-column gates are unchanged).
--   "setupHours"    pack / move / set-up hours the crew record on the report (billed as item code SETUP_HOURS x the rate in force on the report date). Default 0:
--                   every existing row keeps meaning "no set-up hours"; no row is rewritten beyond the metadata default (PG 11+ adds a constant default without a table rewrite).
--   "billingReview" the REVIEW flags stored with the price ({noRate, unitMismatch, held, beforeProjectStart?}: item codes the amount does not include). NULL = nothing to review.
-- CHECK on setupHours is added NOT VALID then VALIDATEd (the validate scan takes only SHARE UPDATE EXCLUSIVE).
-- This is an EXPAND migration (the new code selects the columns), so it lives in prisma/migrations and the pre-deploy `prisma migrate deploy` applies it. It is NOT a contract
-- step: a contract file would leave the new code failing on every drill-report query until it ran. Old code ignores both columns.
-- Safe to re-run. Rollback: prisma/rollback/20261206153000_post_launch_setup_standby_billing.down.sql
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE "DrillReport" ADD COLUMN IF NOT EXISTS "setupHours" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "DrillReport" ADD COLUMN IF NOT EXISTS "billingReview" JSONB;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DrillReport_setupHours_check' AND conrelid = 'public."DrillReport"'::regclass) THEN
    ALTER TABLE "DrillReport" ADD CONSTRAINT "DrillReport_setupHours_check" CHECK ("setupHours" >= 0 AND "setupHours" < 100000) NOT VALID;
  END IF;
END $$;
ALTER TABLE "DrillReport" VALIDATE CONSTRAINT "DrillReport_setupHours_check";
