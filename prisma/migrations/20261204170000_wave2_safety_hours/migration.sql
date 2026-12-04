-- Wave 2, dec4 spec §4: hours worked for LTIFR / TRIFR. Additive: one new tenant table, no existing row or column changes. One figure per company
-- (projectId NULL) or project and exact period; a saved MANUAL figure wins over an automatic source. TIMESHEET and CREW_HOURS are allowed source
-- values for the later hooks, nothing writes them yet. Changes are audited by the app in the same transaction (module safety-hours).
-- Rollback: prisma/rollback/20261204170000_wave2_safety_hours.down.sql
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE TABLE IF NOT EXISTS "SafetyHoursWorked" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "projectId" TEXT,
    "periodStart" DATE NOT NULL,
    "periodEnd" DATE NOT NULL,
    "hours" DECIMAL(12,2) NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "note" TEXT,
    "enteredById" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "SafetyHoursWorked_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "SafetyHoursWorked_companyId_id_key" ON "SafetyHoursWorked"("companyId", "id");
CREATE INDEX IF NOT EXISTS "SafetyHoursWorked_companyId_periodStart_periodEnd_idx" ON "SafetyHoursWorked"("companyId", "periodStart", "periodEnd");
-- one figure per scope and exact period (NULL project = whole company); partial indexes because NULLs are distinct in a plain unique index
CREATE UNIQUE INDEX IF NOT EXISTS "SafetyHoursWorked_company_period_key" ON "SafetyHoursWorked"("companyId", "periodStart", "periodEnd") WHERE "projectId" IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS "SafetyHoursWorked_project_period_key" ON "SafetyHoursWorked"("companyId", "projectId", "periodStart", "periodEnd") WHERE "projectId" IS NOT NULL;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SafetyHoursWorked_companyId_fkey') THEN
    ALTER TABLE "SafetyHoursWorked" ADD CONSTRAINT "SafetyHoursWorked_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SafetyHoursWorked_projectId_fkey') THEN
    ALTER TABLE "SafetyHoursWorked" ADD CONSTRAINT "SafetyHoursWorked_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'SafetyHoursWorked_check') THEN
    ALTER TABLE "SafetyHoursWorked" ADD CONSTRAINT "SafetyHoursWorked_check" CHECK (
      "hours" >= 0 AND "hours" < 10000000000 AND "periodEnd" >= "periodStart" AND "version" >= 1
      AND "source" IN ('MANUAL', 'TIMESHEET', 'CREW_HOURS'));
  END IF;
END $$;

-- Composite tenant FK (Sentinel F7 pattern, listed for scripts/lib/cfk-guard.ts): a figure's project must be in the same company.
DO $$
DECLARE r RECORD; cname TEXT;
BEGIN
  FOR r IN SELECT * FROM (VALUES
  ('SafetyHoursWorked', 'projectId', 'Project')
  ) AS v(child, col, parent) LOOP
    cname := 'cfk_' || r.child || '_' || r.col;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = cname AND conrelid = format('%I', r.child)::regclass) THEN
      EXECUTE format(
        'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("companyId", %I) REFERENCES %I ("companyId", "id") MATCH SIMPLE ON DELETE NO ACTION ON UPDATE NO ACTION',
        r.child, cname, r.col, r.parent);
    END IF;
  END LOOP;
END $$;
