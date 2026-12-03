-- Multi-company session switch (spec multi-company.md 3.2, section 10 item 4): a LoginSession row belongs to its
-- membership. The employees route can still hard-delete a membership (until removal becomes status REMOVED in
-- section 10 item 6); with RESTRICT that delete failed once the person had ever signed in. CASCADE drops the dead
-- membership's session rows with it. Idempotent; lock_timeout keeps it from queueing behind long transactions.
-- Rollback: prisma/rollback/20261204100010_mc_login_session_membership_cascade.down.sql.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DO $$ BEGIN
  IF to_regclass('public."LoginSession"') IS NULL THEN
    RETURN; -- nothing to change (rolled back already, or the expand migration is not applied)
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'LoginSession_membershipId_fkey' AND confdeltype <> 'c'
  ) THEN
    ALTER TABLE "LoginSession" DROP CONSTRAINT "LoginSession_membershipId_fkey";
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LoginSession_membershipId_fkey') THEN
    ALTER TABLE "LoginSession" ADD CONSTRAINT "LoginSession_membershipId_fkey"
      FOREIGN KEY ("membershipId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;
