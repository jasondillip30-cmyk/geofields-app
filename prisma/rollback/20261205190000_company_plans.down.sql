-- Rollback company plans (drops InvoiceRequest and the additive Company columns).
-- Safe to re-run after Company itself has already been dropped (migration-backfill rolls downs twice).
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
DROP TABLE IF EXISTS "InvoiceRequest";
DO $$
BEGIN
  IF to_regclass('public."Company"') IS NOT NULL THEN
    ALTER TABLE "Company" DROP COLUMN IF EXISTS "planCode";
    ALTER TABLE "Company" DROP COLUMN IF EXISTS "planInterval";
    ALTER TABLE "Company" DROP COLUMN IF EXISTS "trialStartedAt";
    ALTER TABLE "Company" DROP COLUMN IF EXISTS "trialEndsAt";
    ALTER TABLE "Company" DROP COLUMN IF EXISTS "trialExtensionUsedAt";
    ALTER TABLE "Company" DROP COLUMN IF EXISTS "pilotEndsAt";
    ALTER TABLE "Company" DROP COLUMN IF EXISTS "paidAt";
  END IF;
END $$;
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261205190000_company_plans';
