-- Plan/trial/pilot fields on Company plus InvoiceRequest (Request invoice). Additive only.
-- Applied only on the local throwaway database. Rollback: prisma/rollback/20261205190000_company_plans.down.sql
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "planCode" TEXT;
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "planInterval" TEXT;
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "trialStartedAt" TIMESTAMP(3);
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "trialEndsAt" TIMESTAMP(3);
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "trialExtensionUsedAt" TIMESTAMP(3);
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "pilotEndsAt" TIMESTAMP(3);
ALTER TABLE "Company" ADD COLUMN IF NOT EXISTS "paidAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "InvoiceRequest" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "planCode" TEXT NOT NULL,
    "planInterval" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "requestedByName" TEXT,
    "requestedByAccountId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "resolvedAt" TIMESTAMP(3),
    "resolvedByName" TEXT,
    CONSTRAINT "InvoiceRequest_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "InvoiceRequest_companyId_id_key" ON "InvoiceRequest"("companyId", "id");
CREATE INDEX IF NOT EXISTS "InvoiceRequest_companyId_createdAt_idx" ON "InvoiceRequest"("companyId", "createdAt");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'InvoiceRequest_companyId_fkey') THEN
    ALTER TABLE "InvoiceRequest" ADD CONSTRAINT "InvoiceRequest_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'InvoiceRequest_status_check') THEN
    ALTER TABLE "InvoiceRequest" ADD CONSTRAINT "InvoiceRequest_status_check" CHECK (status IN ('open', 'paid', 'cancelled'));
  END IF;
END $$;
