-- Rollback company plans (drops InvoiceRequest and the additive Company columns).
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';
DROP TABLE IF EXISTS "InvoiceRequest";
ALTER TABLE "Company" DROP COLUMN IF EXISTS "planCode";
ALTER TABLE "Company" DROP COLUMN IF EXISTS "planInterval";
ALTER TABLE "Company" DROP COLUMN IF EXISTS "trialStartedAt";
ALTER TABLE "Company" DROP COLUMN IF EXISTS "trialEndsAt";
ALTER TABLE "Company" DROP COLUMN IF EXISTS "trialExtensionUsedAt";
ALTER TABLE "Company" DROP COLUMN IF EXISTS "pilotEndsAt";
ALTER TABLE "Company" DROP COLUMN IF EXISTS "paidAt";
