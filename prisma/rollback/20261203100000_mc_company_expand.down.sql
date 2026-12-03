-- Rollback of 20261203100000_mc_company_expand: drop companyId (with its FK and indexes) from every table,
-- then Company and its enums. Run the later down files first. Safe to re-run.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT table_name FROM information_schema.columns
    WHERE table_schema = current_schema() AND column_name = 'companyId' AND table_name <> 'Company'
  LOOP
    EXECUTE format('ALTER TABLE %I DROP COLUMN IF EXISTS "companyId"', r.table_name);
  END LOOP;
END $$;
DROP TABLE IF EXISTS "Company";
DROP TYPE IF EXISTS "CompanyLockReason";
DROP TYPE IF EXISTS "CompanyStatus";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261203100000_mc_company_expand';
