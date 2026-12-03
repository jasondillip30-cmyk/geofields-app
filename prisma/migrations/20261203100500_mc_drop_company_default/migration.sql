-- Multi-company phase 2: drop the transitional company-#1 column default on every tenant companyId column.
-- Every insert must now name its company: the scoped client stamps it; seeds, scripts and signup pass it
-- explicitly (an INSERT without it fails with 23502). Metadata only (no table rewrite); brief ACCESS EXCLUSIVE per table.
-- Safe to re-run (DROP DEFAULT on a column without a default is a no-op). Rollback: prisma/rollback/<this>.down.sql.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

ALTER TABLE "User" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "Client" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "Project" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "ProjectBillingRateItem" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "ProjectChangeOrder" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "ProjectInvoice" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "ProjectInvoicePayment" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "Rig" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "ProjectLaborEntry" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "RigUsage" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "DrillReport" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "OfflineDrillingSubmission" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "DrillReportBillableLine" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "Revenue" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "Expense" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "ProjectOperatingCostPlan" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "ProjectOperatingCostDraft" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "ProjectOperatingCostCorrection" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "AuditLog" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "Mechanic" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "MaintenanceRequest" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "WorkshopDailyUpdate" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "InventorySupplier" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "InventoryLocation" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "InventoryItem" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "InventoryMovement" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "InventoryUsageRequest" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "InventoryUsageRequestBatch" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "InventoryUsageRequestBatchLine" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "MaintenanceUpdate" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "Inspection" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "Approval" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "SummaryReport" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "BreakdownReport" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "SafetyIncident" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "SafetyAction" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "SafetyIncidentEvent" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "BudgetPlan" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "AlertCenterState" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "CopilotChatThread" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "CopilotChatMessage" ALTER COLUMN "companyId" DROP DEFAULT;
ALTER TABLE "AppSetting" ALTER COLUMN "companyId" DROP DEFAULT;
