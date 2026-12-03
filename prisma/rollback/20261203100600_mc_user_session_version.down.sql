-- Rollback of 20261203100600_mc_user_session_version. Roll the code back first (it reads the column). Safe to re-run.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE "User" DROP COLUMN IF EXISTS "sessionVersion";

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261203100600_mc_user_session_version';
