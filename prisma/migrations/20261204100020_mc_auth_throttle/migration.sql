-- Permanent attempt throttle (spec 3.1 `t:`, `ti:` and the per-challenge cap; Sentinel auth-core review, must-fix 1).
-- The second-factor limits must ship whether or not the droppable M3 login throttle (LoginThrottle, 20261203100800)
-- does, so they get their own global table. Hashed keys only; no companyId (attempts come before any company).
-- New table: no lock on existing tables. Safe to re-run.
-- Rollback: prisma/rollback/20261204100020_mc_auth_throttle.down.sql.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE TABLE IF NOT EXISTS "AuthThrottle" (
    "keyHash" TEXT NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "windowStart" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedUntil" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AuthThrottle_pkey" PRIMARY KEY ("keyHash")
);

CREATE INDEX IF NOT EXISTS "AuthThrottle_updatedAt_idx" ON "AuthThrottle"("updatedAt");
