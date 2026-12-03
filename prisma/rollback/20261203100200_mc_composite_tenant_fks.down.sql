-- Rollback of 20261203100200_mc_composite_tenant_fks: drop every composite tenant FK (cfk_*). Safe to re-run.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT c.conrelid::regclass AS tbl, c.conname
    FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE n.nspname = current_schema() AND c.contype = 'f' AND c.conname LIKE 'cfk\_%'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT IF EXISTS %I', r.tbl, r.conname);
  END LOOP;
END $$;
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261203100200_mc_composite_tenant_fks';
