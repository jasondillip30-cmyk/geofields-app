-- Wave 2, dec4 spec §1: per-company, per-role cost visibility. Additive: one new table, no existing row or column changes. A missing row means
-- the role default (ON for ADMIN, MANAGER, OFFICE; OFF for every other role); a row is an Admin's explicit choice. Changes are audited by the
-- app in the same transaction (module admin_settings, entityType cost_visibility). Rollback: prisma/rollback/20261204160000_wave2_cost_visibility.down.sql
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE TABLE IF NOT EXISTS "CostVisibilitySetting" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "role" "UserRole" NOT NULL,
    "visible" BOOLEAN NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "updatedById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "CostVisibilitySetting_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "CostVisibilitySetting_companyId_role_key" ON "CostVisibilitySetting"("companyId", "role");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CostVisibilitySetting_companyId_fkey') THEN
    ALTER TABLE "CostVisibilitySetting" ADD CONSTRAINT "CostVisibilitySetting_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'CostVisibilitySetting_version_check') THEN
    ALTER TABLE "CostVisibilitySetting" ADD CONSTRAINT "CostVisibilitySetting_version_check" CHECK ("version" >= 1);
  END IF;
END $$;
