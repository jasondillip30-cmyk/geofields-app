-- Rollback of 20261203100800_mc_login_throttle (roll the code back first). Throttle rows are disposable. Safe to re-run.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DROP TABLE IF EXISTS "LoginThrottle";

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261203100800_mc_login_throttle';
