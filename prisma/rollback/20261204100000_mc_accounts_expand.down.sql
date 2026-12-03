-- Rollback of 20261204100000_mc_accounts_expand. Roll the code back first. Drops the account tables, invites and
-- join links (and their rows) and the new membership columns on "User". Only safe before the contract migration
-- (afterwards "User".email / passwordHash no longer exist). Safe to re-run.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE "User" DROP CONSTRAINT IF EXISTS "cfk_User_inviteId";
ALTER TABLE "User" DROP CONSTRAINT IF EXISTS "cfk_User_joinLinkId";
ALTER TABLE "User" DROP CONSTRAINT IF EXISTS "User_inviteId_fkey";
ALTER TABLE "User" DROP CONSTRAINT IF EXISTS "User_joinLinkId_fkey";
ALTER TABLE "User" DROP CONSTRAINT IF EXISTS "User_accountId_fkey";
DROP TABLE IF EXISTS "LoginSession";
DROP TABLE IF EXISTS "JoinLink";
DROP TABLE IF EXISTS "UserInvite";
DROP TABLE IF EXISTS "AccountEvent";
DROP TABLE IF EXISTS "AccountToken";
DROP TABLE IF EXISTS "AccountRecoveryCode";
DROP TABLE IF EXISTS "AccountIdentity";
DROP INDEX IF EXISTS "User_companyId_accountId_key";
DROP INDEX IF EXISTS "User_accountId_idx";
ALTER TABLE "User" DROP COLUMN IF EXISTS "accountId", DROP COLUMN IF EXISTS "status", DROP COLUMN IF EXISTS "removedAt",
  DROP COLUMN IF EXISTS "inviteId", DROP COLUMN IF EXISTS "joinLinkId";
DROP TABLE IF EXISTS "Account";
DROP TYPE IF EXISTS "AuthProvider";
DROP TYPE IF EXISTS "AccountTokenKind";
DROP TYPE IF EXISTS "MembershipStatus";

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261204100000_mc_accounts_expand';
