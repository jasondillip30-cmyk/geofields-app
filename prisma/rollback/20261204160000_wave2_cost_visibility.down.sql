-- Rollback of 20261204160000_wave2_cost_visibility: drops the table (every role returns to its default). Safe to re-run.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TABLE IF EXISTS "CostVisibilitySetting";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261204160000_wave2_cost_visibility';
COMMIT;
