-- Rollback of 20261204100020_mc_auth_throttle (roll the code back first: without this table the 2FA routes fail).
-- Throttle rows are disposable. One transaction (SET LOCAL needs it; run with plain psql -f). Safe to re-run.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DROP TABLE IF EXISTS "AuthThrottle";

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261204100020_mc_auth_throttle';
COMMIT;
