-- Multi-company phase 1, migration B1 (backfill + NOT NULL). Spec multi-company.md section 5 steps 4-5.
-- Every existing row belongs to GeoFields (company #1, id "cmp_geofields"). Safe to run more than once:
-- the insert is ON CONFLICT DO NOTHING, the updates only touch NULL rows, SET NOT NULL / SET DEFAULT are idempotent.
-- The column DEFAULT 'cmp_geofields' is TRANSITIONAL: it keeps today's single-company code (which does not stamp
-- companyId yet) working until the scoped client is wired in phase 2. Phase 2 must drop it before any company #2.

-- Fail fast instead of queueing behind a long-running query (Sentinel F6). Transaction-local:
-- Prisma sends this file as one multi-statement query, so it runs as one implicit transaction.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

INSERT INTO "Company" ("id", "name", "code", "status", "blobPrefix", "settingsJson", "createdAt", "updatedAt")
VALUES ('cmp_geofields', 'GeoFields', 'geofields', 'ACTIVE', 'c/cmp_geofields/', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;

-- Backfill
UPDATE "AlertCenterState" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "AppSetting" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "Approval" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "AuditLog" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "BreakdownReport" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "BudgetPlan" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "Client" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "CopilotChatMessage" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "CopilotChatThread" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "DrillReport" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "DrillReportBillableLine" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "Expense" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "Inspection" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "InventoryItem" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "InventoryLocation" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "InventoryMovement" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "InventorySupplier" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "InventoryUsageRequest" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "InventoryUsageRequestBatch" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "InventoryUsageRequestBatchLine" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "MaintenanceRequest" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "MaintenanceUpdate" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "Mechanic" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "OfflineDrillingSubmission" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "Project" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "ProjectBillingRateItem" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "ProjectChangeOrder" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "ProjectInvoice" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "ProjectInvoicePayment" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "ProjectLaborEntry" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "ProjectOperatingCostCorrection" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "ProjectOperatingCostDraft" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "ProjectOperatingCostPlan" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "Revenue" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "Rig" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "RigUsage" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "SafetyAction" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "SafetyIncident" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "SafetyIncidentEvent" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "SummaryReport" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "User" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;
UPDATE "WorkshopDailyUpdate" SET "companyId" = 'cmp_geofields' WHERE "companyId" IS NULL;

-- Verify: no NULL companyId left anywhere before the column becomes NOT NULL.
DO $$
DECLARE t TEXT; n BIGINT;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'AlertCenterState', 'AppSetting', 'Approval', 'AuditLog', 'BreakdownReport', 'BudgetPlan', 'Client', 'CopilotChatMessage', 'CopilotChatThread', 'DrillReport', 'DrillReportBillableLine', 'Expense', 'Inspection', 'InventoryItem', 'InventoryLocation', 'InventoryMovement', 'InventorySupplier', 'InventoryUsageRequest', 'InventoryUsageRequestBatch', 'InventoryUsageRequestBatchLine', 'MaintenanceRequest', 'MaintenanceUpdate', 'Mechanic', 'OfflineDrillingSubmission', 'Project', 'ProjectBillingRateItem', 'ProjectChangeOrder', 'ProjectInvoice', 'ProjectInvoicePayment', 'ProjectLaborEntry', 'ProjectOperatingCostCorrection', 'ProjectOperatingCostDraft', 'ProjectOperatingCostPlan', 'Revenue', 'Rig', 'RigUsage', 'SafetyAction', 'SafetyIncident', 'SafetyIncidentEvent', 'SummaryReport', 'User', 'WorkshopDailyUpdate'
  ] LOOP
    EXECUTE format('SELECT count(*) FROM %I WHERE "companyId" IS NULL', t) INTO n;
    IF n > 0 THEN RAISE EXCEPTION 'companyId backfill incomplete: % has % NULL rows', t, n; END IF;
  END LOOP;
END $$;

-- Contract: NOT NULL + transitional default
-- AlterTable
ALTER TABLE "AlertCenterState" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "AppSetting" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "Approval" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "AuditLog" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "BreakdownReport" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "BudgetPlan" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "Client" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "CopilotChatMessage" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "CopilotChatThread" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "DrillReport" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "DrillReportBillableLine" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "Expense" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "Inspection" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "InventoryItem" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "InventoryLocation" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "InventoryMovement" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "InventorySupplier" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "InventoryUsageRequest" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "InventoryUsageRequestBatch" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "InventoryUsageRequestBatchLine" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "MaintenanceRequest" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "MaintenanceUpdate" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "Mechanic" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "OfflineDrillingSubmission" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "Project" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "ProjectBillingRateItem" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "ProjectChangeOrder" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "ProjectInvoice" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "ProjectInvoicePayment" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "ProjectLaborEntry" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "ProjectOperatingCostCorrection" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "ProjectOperatingCostDraft" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "ProjectOperatingCostPlan" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "Revenue" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "Rig" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "RigUsage" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "SafetyAction" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "SafetyIncident" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "SafetyIncidentEvent" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "SummaryReport" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "User" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

-- AlterTable
ALTER TABLE "WorkshopDailyUpdate" ALTER COLUMN "companyId" SET NOT NULL,
ALTER COLUMN "companyId" SET DEFAULT 'cmp_geofields';

