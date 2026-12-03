-- Rollback of 20261203100100_mc_company_backfill_not_null: companyId back to nullable, no default.
-- The backfilled values stay (harmless: every row is company #1). Safe to re-run.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT table_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND column_name = 'companyId' AND table_name <> 'Company'
  LOOP
    EXECUTE format('ALTER TABLE %I ALTER COLUMN "companyId" DROP DEFAULT, ALTER COLUMN "companyId" DROP NOT NULL', r.table_name);
  END LOOP;
END $$;
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261203100100_mc_company_backfill_not_null';
