-- Rollback of 20261204170000_wave2_safety_hours: drops the table (the rates then show "n/a" until hours are entered again). Safe to re-run.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TABLE IF EXISTS "SafetyHoursWorked";
DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261204170000_wave2_safety_hours';
COMMIT;
