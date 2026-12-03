-- Multi-company login throttle (spec 1 and 3.1; M3, DROPPABLE with its code commit until Jason confirms M3).
-- Global table (no companyId): hashed keys only. New table, so no lock on existing tables.
-- Safe to re-run. Rollback: prisma/rollback/20261203100800_mc_login_throttle.down.sql.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE TABLE IF NOT EXISTS "LoginThrottle" (
    "keyHash" TEXT NOT NULL,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "windowStart" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lockedUntil" TIMESTAMP(3),
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LoginThrottle_pkey" PRIMARY KEY ("keyHash")
);

CREATE INDEX IF NOT EXISTS "LoginThrottle_updatedAt_idx" ON "LoginThrottle"("updatedAt");
