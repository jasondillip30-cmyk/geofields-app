-- Multi-company phase 1, migration B3: validate the composite tenant FKs added NOT VALID by B2.
-- Own migration = own transaction, so B2's brief SHARE ROW EXCLUSIVE locks are already released.
-- VALIDATE CONSTRAINT takes SHARE UPDATE EXCLUSIVE on the child and ROW SHARE on the parent: reads and
-- writes continue while each table is scanned. Idempotent: only not-yet-validated cfk_* are touched.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '300s';

DO $$
DECLARE r RECORD;
BEGIN
  FOR r IN
    SELECT c.conrelid::regclass AS tbl, c.conname
    FROM pg_constraint c JOIN pg_namespace n ON n.oid = c.connamespace
    WHERE n.nspname = current_schema() AND c.contype = 'f' AND c.conname LIKE 'cfk\_%' AND NOT c.convalidated
    ORDER BY c.conname
  LOOP
    EXECUTE format('ALTER TABLE %s VALIDATE CONSTRAINT %I', r.tbl, r.conname);
  END LOOP;
END $$;
