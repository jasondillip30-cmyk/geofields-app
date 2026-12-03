-- Multi-company: accounts and memberships, expand step (spec multi-company.md section 1, 3.1-3.3 and 10 item 2;
-- Jason, DECISIONS.md Dec 2, 2026 10:18 PM and 10:23 PM). New, empty tables; new NULLABLE columns on "User" (the
-- membership) and its (companyId, accountId) unique (NULLs do not collide). "User".email / passwordHash stay until the
-- contract migration after the backfill (scripts/backfill-accounts.ts). Idempotent. lock_timeout keeps the ALTER on
-- "User" from queueing behind long transactions. Rollback: prisma/rollback/20261204100000_mc_accounts_expand.down.sql.
-- Row-level security for UserInvite / JoinLink (20261204100100) waits for the RLS work (parked on wip/mc-rls).
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

-- CreateEnum
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'MembershipStatus') THEN
    CREATE TYPE "MembershipStatus" AS ENUM ('PENDING', 'ACTIVE', 'REMOVED');
  END IF;
END $$;

-- CreateEnum
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'AccountTokenKind') THEN
    CREATE TYPE "AccountTokenKind" AS ENUM ('VERIFY_EMAIL', 'PASSWORD_RESET');
  END IF;
END $$;

-- CreateEnum
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'AuthProvider') THEN
    CREATE TYPE "AuthProvider" AS ENUM ('GOOGLE');
  END IF;
END $$;

-- AlterTable
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "accountId" TEXT,
ADD COLUMN IF NOT EXISTS "inviteId" TEXT,
ADD COLUMN IF NOT EXISTS "joinLinkId" TEXT,
ADD COLUMN IF NOT EXISTS "removedAt" TIMESTAMP(3),
ADD COLUMN IF NOT EXISTS "status" "MembershipStatus" NOT NULL DEFAULT 'ACTIVE';

-- CreateTable
CREATE TABLE IF NOT EXISTS "Account" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "emailVerifiedAt" TIMESTAMP(3),
    "firstName" TEXT NOT NULL,
    "surname" TEXT NOT NULL,
    "passwordHash" TEXT,
    "phone" TEXT,
    "photoKey" TEXT,
    "locale" TEXT NOT NULL DEFAULT 'en',
    "sessionVersion" INTEGER NOT NULL DEFAULT 1,
    "totpSecretEnc" TEXT,
    "totpEnrolledAt" TIMESTAMP(3),
    "totpLastStep" INTEGER,
    "lastMembershipId" TEXT,
    "disabledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AccountIdentity" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "provider" "AuthProvider" NOT NULL,
    "subject" TEXT NOT NULL,
    "emailAtLink" TEXT NOT NULL,
    "linkedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccountIdentity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AccountRecoveryCode" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "usedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccountRecoveryCode_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AccountToken" (
    "id" TEXT NOT NULL,
    "kind" "AccountTokenKind" NOT NULL,
    "accountId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "linkTokenHash" TEXT NOT NULL,
    "codeHash" TEXT,
    "ticketHash" TEXT,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "usedAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "AccountToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "LoginSession" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "membershipId" TEXT,
    "amr" TEXT[],
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LoginSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "AccountEvent" (
    "id" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "ipHash" TEXT,
    "detailsJson" TEXT NOT NULL DEFAULT '{}',
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AccountEvent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "UserInvite" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "role" "UserRole" NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "acceptedAt" TIMESTAMP(3),
    "acceptedAccountId" TEXT,
    "revokedAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "UserInvite_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "JoinLink" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "role" "UserRole" NOT NULL,
    "requiresApproval" BOOLEAN NOT NULL DEFAULT true,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "maxUses" INTEGER,
    "useCount" INTEGER NOT NULL DEFAULT 0,
    "revokedAt" TIMESTAMP(3),
    "createdById" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JoinLink_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "Account_email_key" ON "Account"("email");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AccountIdentity_accountId_idx" ON "AccountIdentity"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "AccountIdentity_provider_subject_key" ON "AccountIdentity"("provider", "subject");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AccountRecoveryCode_accountId_idx" ON "AccountRecoveryCode"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "AccountToken_linkTokenHash_key" ON "AccountToken"("linkTokenHash");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AccountToken_accountId_kind_sentAt_idx" ON "AccountToken"("accountId", "kind", "sentAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "LoginSession_accountId_revokedAt_idx" ON "LoginSession"("accountId", "revokedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "LoginSession_membershipId_revokedAt_idx" ON "LoginSession"("membershipId", "revokedAt");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "AccountEvent_accountId_at_idx" ON "AccountEvent"("accountId", "at");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "UserInvite_tokenHash_key" ON "UserInvite"("tokenHash");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "UserInvite_companyId_email_idx" ON "UserInvite"("companyId", "email");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "UserInvite_companyId_id_key" ON "UserInvite"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "JoinLink_tokenHash_key" ON "JoinLink"("tokenHash");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "JoinLink_companyId_createdAt_idx" ON "JoinLink"("companyId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "JoinLink_companyId_id_key" ON "JoinLink"("companyId", "id");

-- CreateIndex
CREATE INDEX IF NOT EXISTS "User_accountId_idx" ON "User"("accountId");

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "User_companyId_accountId_key" ON "User"("companyId", "accountId");

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'User_accountId_fkey') THEN
    ALTER TABLE "User" ADD CONSTRAINT "User_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'User_inviteId_fkey') THEN
    ALTER TABLE "User" ADD CONSTRAINT "User_inviteId_fkey" FOREIGN KEY ("inviteId") REFERENCES "UserInvite"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'User_joinLinkId_fkey') THEN
    ALTER TABLE "User" ADD CONSTRAINT "User_joinLinkId_fkey" FOREIGN KEY ("joinLinkId") REFERENCES "JoinLink"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AccountIdentity_accountId_fkey') THEN
    ALTER TABLE "AccountIdentity" ADD CONSTRAINT "AccountIdentity_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AccountRecoveryCode_accountId_fkey') THEN
    ALTER TABLE "AccountRecoveryCode" ADD CONSTRAINT "AccountRecoveryCode_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AccountToken_accountId_fkey') THEN
    ALTER TABLE "AccountToken" ADD CONSTRAINT "AccountToken_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LoginSession_accountId_fkey') THEN
    ALTER TABLE "LoginSession" ADD CONSTRAINT "LoginSession_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'LoginSession_membershipId_fkey') THEN
    ALTER TABLE "LoginSession" ADD CONSTRAINT "LoginSession_membershipId_fkey" FOREIGN KEY ("membershipId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AccountEvent_accountId_fkey') THEN
    ALTER TABLE "AccountEvent" ADD CONSTRAINT "AccountEvent_accountId_fkey" FOREIGN KEY ("accountId") REFERENCES "Account"("id") ON DELETE CASCADE ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'UserInvite_companyId_fkey') THEN
    ALTER TABLE "UserInvite" ADD CONSTRAINT "UserInvite_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'UserInvite_acceptedAccountId_fkey') THEN
    ALTER TABLE "UserInvite" ADD CONSTRAINT "UserInvite_acceptedAccountId_fkey" FOREIGN KEY ("acceptedAccountId") REFERENCES "Account"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'UserInvite_createdById_fkey') THEN
    ALTER TABLE "UserInvite" ADD CONSTRAINT "UserInvite_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'JoinLink_companyId_fkey') THEN
    ALTER TABLE "JoinLink" ADD CONSTRAINT "JoinLink_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
  END IF;
END $$;

-- AddForeignKey
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'JoinLink_createdById_fkey') THEN
    ALTER TABLE "JoinLink" ADD CONSTRAINT "JoinLink_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- Composite tenant FKs (Sentinel F7 pattern, listed for scripts/lib/cfk-guard.ts). Tables are new or the columns
-- are new and NULL, so the constraints are added VALID directly.
DO $$
DECLARE r RECORD; cname TEXT;
BEGIN
  FOR r IN SELECT * FROM (VALUES
  ('UserInvite', 'createdById', 'User'),
  ('JoinLink', 'createdById', 'User'),
  ('User', 'inviteId', 'UserInvite'),
  ('User', 'joinLinkId', 'JoinLink')
  ) AS v(child, col, parent) LOOP
    cname := 'cfk_' || r.child || '_' || r.col;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = cname AND conrelid = format('%I', r.child)::regclass) THEN
      EXECUTE format(
        'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("companyId", %I) REFERENCES %I ("companyId", "id") MATCH SIMPLE ON DELETE NO ACTION ON UPDATE NO ACTION',
        r.child, cname, r.col, r.parent);
    END IF;
  END LOOP;
END $$;

-- Checks: normalised account email; join links never grant ADMIN or MANAGER; sane counters.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Account_email_normalised_check') THEN
    ALTER TABLE "Account" ADD CONSTRAINT "Account_email_normalised_check" CHECK ("email" = lower(btrim("email")) AND length("email") > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'Account_names_check') THEN
    ALTER TABLE "Account" ADD CONSTRAINT "Account_names_check" CHECK (length(btrim("firstName")) > 0 AND length(btrim("surname")) > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'UserInvite_email_normalised_check') THEN
    ALTER TABLE "UserInvite" ADD CONSTRAINT "UserInvite_email_normalised_check" CHECK ("email" = lower(btrim("email")) AND length("email") > 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'JoinLink_role_check') THEN
    ALTER TABLE "JoinLink" ADD CONSTRAINT "JoinLink_role_check" CHECK ("role" NOT IN ('ADMIN', 'MANAGER'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'JoinLink_uses_check') THEN
    ALTER TABLE "JoinLink" ADD CONSTRAINT "JoinLink_uses_check" CHECK ("useCount" >= 0 AND ("maxUses" IS NULL OR ("maxUses" > 0 AND "useCount" <= "maxUses")));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'AccountToken_attempts_check') THEN
    ALTER TABLE "AccountToken" ADD CONSTRAINT "AccountToken_attempts_check" CHECK ("attempts" >= 0);
  END IF;
END $$;

-- One open invite per (company, email): resend revokes the previous one first.
CREATE UNIQUE INDEX IF NOT EXISTS "UserInvite_one_open_per_email" ON "UserInvite"("companyId", "email") WHERE "acceptedAt" IS NULL AND "revokedAt" IS NULL;
-- Session check: live sessions of a membership / an account (logout everywhere, removal).
CREATE INDEX IF NOT EXISTS "LoginSession_live_idx" ON "LoginSession"("membershipId") WHERE "revokedAt" IS NULL;
