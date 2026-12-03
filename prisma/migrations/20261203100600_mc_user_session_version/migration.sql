-- Multi-company phase 2 (spec 3.2): User.sessionVersion. The session token carries it; every request compares it
-- with the DB, so bumping it (role change, deactivation, password change) ends that user's sessions at once.
-- Existing rows get 1. Adding a NOT NULL column with a constant default is metadata only in Postgres 11+.
-- Safe to re-run. Rollback: prisma/rollback/20261203100600_mc_user_session_version.down.sql.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "sessionVersion" INTEGER NOT NULL DEFAULT 1;
