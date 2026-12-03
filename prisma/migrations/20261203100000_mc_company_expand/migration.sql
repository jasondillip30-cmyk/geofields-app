-- Multi-company phase 1, migration A (expand, additive). Spec: geofields-team/specs/multi-company.md sections 1 and 5 (steps 1-2).
-- Creates the global Company table, inserts company #1 (fixed id "cmp_geofields", code "geofields", ACTIVE),
-- and adds a NULLABLE "companyId" (FK to Company, ON DELETE/UPDATE RESTRICT) to every tenant table.
-- "@@unique([companyId, id])" is created now: it is the leading-companyId index and the target for the
-- composite foreign keys added in a later migration. Nothing here rewrites or deletes existing rows.

-- Fail fast instead of queueing behind a long-running query (Sentinel F6). Transaction-local:
-- Prisma sends this file as one multi-statement query, so it runs as one implicit transaction.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

-- CreateEnum
CREATE TYPE "CompanyStatus" AS ENUM ('PENDING_PAYMENT', 'ACTIVE', 'LOCKED_UNPAID', 'SUSPENDED', 'OFFBOARDING', 'DELETED');

-- CreateEnum
CREATE TYPE "CompanyLockReason" AS ENUM ('PENDING_PAYMENT', 'NON_PAYMENT', 'MANUAL');

-- AlterTable
ALTER TABLE "AlertCenterState" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "AppSetting" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "Approval" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "AuditLog" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "BreakdownReport" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "BudgetPlan" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "Client" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "CopilotChatMessage" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "CopilotChatThread" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "DrillReport" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "DrillReportBillableLine" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "Expense" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "Inspection" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "InventoryItem" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "InventoryLocation" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "InventoryMovement" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "InventorySupplier" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "InventoryUsageRequest" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "InventoryUsageRequestBatch" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "InventoryUsageRequestBatchLine" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "MaintenanceRequest" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "MaintenanceUpdate" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "Mechanic" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "OfflineDrillingSubmission" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "Project" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "ProjectBillingRateItem" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "ProjectChangeOrder" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "ProjectInvoice" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "ProjectInvoicePayment" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "ProjectLaborEntry" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "ProjectOperatingCostCorrection" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "ProjectOperatingCostDraft" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "ProjectOperatingCostPlan" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "Revenue" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "Rig" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "RigUsage" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "SafetyAction" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "SafetyIncident" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "SafetyIncidentEvent" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "SummaryReport" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "companyId" TEXT;

-- AlterTable
ALTER TABLE "WorkshopDailyUpdate" ADD COLUMN     "companyId" TEXT;

-- CreateTable
CREATE TABLE "Company" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "status" "CompanyStatus" NOT NULL DEFAULT 'PENDING_PAYMENT',
    "lockedAt" TIMESTAMP(3),
    "lockedReason" "CompanyLockReason",
    "dataRegion" TEXT,
    "blobPrefix" TEXT NOT NULL,
    "settingsJson" TEXT NOT NULL DEFAULT '{}',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Company_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Company_code_key" ON "Company"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Company_blobPrefix_key" ON "Company"("blobPrefix");

-- CreateIndex
CREATE UNIQUE INDEX "AlertCenterState_companyId_id_key" ON "AlertCenterState"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AppSetting_companyId_key_key" ON "AppSetting"("companyId", "key");

-- CreateIndex
CREATE UNIQUE INDEX "Approval_companyId_id_key" ON "Approval"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AuditLog_companyId_id_key" ON "AuditLog"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "BreakdownReport_companyId_id_key" ON "BreakdownReport"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "BudgetPlan_companyId_id_key" ON "BudgetPlan"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Client_companyId_id_key" ON "Client"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CopilotChatMessage_companyId_id_key" ON "CopilotChatMessage"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CopilotChatThread_companyId_id_key" ON "CopilotChatThread"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "DrillReport_companyId_id_key" ON "DrillReport"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "DrillReportBillableLine_companyId_id_key" ON "DrillReportBillableLine"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Expense_companyId_id_key" ON "Expense"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Inspection_companyId_id_key" ON "Inspection"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryItem_companyId_id_key" ON "InventoryItem"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryLocation_companyId_id_key" ON "InventoryLocation"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryMovement_companyId_id_key" ON "InventoryMovement"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "InventorySupplier_companyId_id_key" ON "InventorySupplier"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryUsageRequest_companyId_id_key" ON "InventoryUsageRequest"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryUsageRequestBatch_companyId_id_key" ON "InventoryUsageRequestBatch"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "InventoryUsageRequestBatchLine_companyId_id_key" ON "InventoryUsageRequestBatchLine"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "MaintenanceRequest_companyId_id_key" ON "MaintenanceRequest"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "MaintenanceUpdate_companyId_id_key" ON "MaintenanceUpdate"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Mechanic_companyId_id_key" ON "Mechanic"("companyId", "id");

-- CreateIndex
CREATE INDEX "OfflineDrillingSubmission_companyId_createdAt_idx" ON "OfflineDrillingSubmission"("companyId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Project_companyId_id_key" ON "Project"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectBillingRateItem_companyId_id_key" ON "ProjectBillingRateItem"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectChangeOrder_companyId_id_key" ON "ProjectChangeOrder"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectInvoice_companyId_id_key" ON "ProjectInvoice"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectInvoicePayment_companyId_id_key" ON "ProjectInvoicePayment"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectLaborEntry_companyId_id_key" ON "ProjectLaborEntry"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectOperatingCostCorrection_companyId_id_key" ON "ProjectOperatingCostCorrection"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectOperatingCostDraft_companyId_id_key" ON "ProjectOperatingCostDraft"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ProjectOperatingCostPlan_companyId_id_key" ON "ProjectOperatingCostPlan"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Revenue_companyId_id_key" ON "Revenue"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "Rig_companyId_id_key" ON "Rig"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "RigUsage_companyId_id_key" ON "RigUsage"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "SafetyAction_companyId_id_key" ON "SafetyAction"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "SafetyIncident_companyId_id_key" ON "SafetyIncident"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "SafetyIncidentEvent_companyId_id_key" ON "SafetyIncidentEvent"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "SummaryReport_companyId_id_key" ON "SummaryReport"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "User_companyId_id_key" ON "User"("companyId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "WorkshopDailyUpdate_companyId_id_key" ON "WorkshopDailyUpdate"("companyId", "id");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Client" ADD CONSTRAINT "Client_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Project" ADD CONSTRAINT "Project_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ProjectBillingRateItem" ADD CONSTRAINT "ProjectBillingRateItem_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ProjectChangeOrder" ADD CONSTRAINT "ProjectChangeOrder_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ProjectInvoice" ADD CONSTRAINT "ProjectInvoice_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ProjectInvoicePayment" ADD CONSTRAINT "ProjectInvoicePayment_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Rig" ADD CONSTRAINT "Rig_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ProjectLaborEntry" ADD CONSTRAINT "ProjectLaborEntry_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "RigUsage" ADD CONSTRAINT "RigUsage_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "DrillReport" ADD CONSTRAINT "DrillReport_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "OfflineDrillingSubmission" ADD CONSTRAINT "OfflineDrillingSubmission_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "DrillReportBillableLine" ADD CONSTRAINT "DrillReportBillableLine_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Revenue" ADD CONSTRAINT "Revenue_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Expense" ADD CONSTRAINT "Expense_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ProjectOperatingCostPlan" ADD CONSTRAINT "ProjectOperatingCostPlan_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ProjectOperatingCostDraft" ADD CONSTRAINT "ProjectOperatingCostDraft_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "ProjectOperatingCostCorrection" ADD CONSTRAINT "ProjectOperatingCostCorrection_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Mechanic" ADD CONSTRAINT "Mechanic_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MaintenanceRequest" ADD CONSTRAINT "MaintenanceRequest_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "WorkshopDailyUpdate" ADD CONSTRAINT "WorkshopDailyUpdate_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "InventorySupplier" ADD CONSTRAINT "InventorySupplier_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "InventoryLocation" ADD CONSTRAINT "InventoryLocation_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "InventoryItem" ADD CONSTRAINT "InventoryItem_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "InventoryMovement" ADD CONSTRAINT "InventoryMovement_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "InventoryUsageRequest" ADD CONSTRAINT "InventoryUsageRequest_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "InventoryUsageRequestBatch" ADD CONSTRAINT "InventoryUsageRequestBatch_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "InventoryUsageRequestBatchLine" ADD CONSTRAINT "InventoryUsageRequestBatchLine_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "MaintenanceUpdate" ADD CONSTRAINT "MaintenanceUpdate_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Inspection" ADD CONSTRAINT "Inspection_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "Approval" ADD CONSTRAINT "Approval_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SummaryReport" ADD CONSTRAINT "SummaryReport_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "BreakdownReport" ADD CONSTRAINT "BreakdownReport_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SafetyIncident" ADD CONSTRAINT "SafetyIncident_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SafetyAction" ADD CONSTRAINT "SafetyAction_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "SafetyIncidentEvent" ADD CONSTRAINT "SafetyIncidentEvent_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "BudgetPlan" ADD CONSTRAINT "BudgetPlan_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AlertCenterState" ADD CONSTRAINT "AlertCenterState_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CopilotChatThread" ADD CONSTRAINT "CopilotChatThread_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "CopilotChatMessage" ADD CONSTRAINT "CopilotChatMessage_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;

-- AddForeignKey
ALTER TABLE "AppSetting" ADD CONSTRAINT "AppSetting_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;


-- Company code format (spec section 3.7): normalised lowercase slug, 3-32 chars, single inner hyphens, not purely numeric.
ALTER TABLE "Company" ADD CONSTRAINT "Company_code_format_check"
  CHECK ("code" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' AND char_length("code") BETWEEN 3 AND 32 AND "code" !~ '^[0-9]+$');

-- Blob prefix is derived from the id (spec section 4): c/<id>/
ALTER TABLE "Company" ADD CONSTRAINT "Company_blobPrefix_check" CHECK ("blobPrefix" = 'c/' || "id" || '/');

-- Company #1. Idempotent.
INSERT INTO "Company" ("id", "name", "code", "status", "blobPrefix", "settingsJson", "createdAt", "updatedAt")
VALUES ('cmp_geofields', 'GeoFields', 'geofields', 'ACTIVE', 'c/cmp_geofields/', '{}', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;
