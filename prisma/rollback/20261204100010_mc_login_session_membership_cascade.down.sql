-- Rollback of 20261204100010_mc_login_session_membership_cascade: back to ON DELETE RESTRICT. Then remove the
-- migration's row from "_prisma_migrations". Idempotent.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
DO $$ BEGIN
  IF to_regclass('public."LoginSession"') IS NULL THEN
    RETURN; -- nothing to change (rolled back already, or the expand migration is not applied)
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LoginSession_membershipId_fkey' AND confdeltype <> 'r') THEN
    ALTER TABLE "LoginSession" DROP CONSTRAINT "LoginSession_membershipId_fkey";
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LoginSession_membershipId_fkey') THEN
    ALTER TABLE "LoginSession" ADD CONSTRAINT "LoginSession_membershipId_fkey"
      FOREIGN KEY ("membershipId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;
DELETE FROM "_prisma_migrations" WHERE migration_name = '20261204100010_mc_login_session_membership_cascade';
