-- Rollback of 20261203100700_mc_company_leading_indexes: puts the three AuditLog indexes back, then drops the company-leading indexes.
-- Safe to re-run.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '300s';

CREATE INDEX IF NOT EXISTS "AuditLog_createdAt_idx" ON "AuditLog"("createdAt");
CREATE INDEX IF NOT EXISTS "AuditLog_module_action_idx" ON "AuditLog"("module", "action");
CREATE INDEX IF NOT EXISTS "AuditLog_entityType_entityId_idx" ON "AuditLog"("entityType", "entityId");

DROP INDEX IF EXISTS "User_companyId_role_isActive_idx";
DROP INDEX IF EXISTS "Project_companyId_status_idx";
DROP INDEX IF EXISTS "Project_companyId_clientId_idx";
DROP INDEX IF EXISTS "ProjectBillingRateItem_companyId_projectId_idx";
DROP INDEX IF EXISTS "ProjectChangeOrder_companyId_projectId_createdAt_idx";
DROP INDEX IF EXISTS "ProjectInvoice_companyId_status_issueDate_idx";
DROP INDEX IF EXISTS "ProjectInvoicePayment_companyId_invoiceId_paymentDate_idx";
DROP INDEX IF EXISTS "Rig_companyId_status_idx";
DROP INDEX IF EXISTS "ProjectLaborEntry_companyId_projectId_workDate_idx";
DROP INDEX IF EXISTS "RigUsage_companyId_rigId_startDate_idx";
DROP INDEX IF EXISTS "DrillReport_companyId_date_idx";
DROP INDEX IF EXISTS "DrillReport_companyId_projectId_date_idx";
DROP INDEX IF EXISTS "DrillReportBillableLine_companyId_drillReportId_idx";
DROP INDEX IF EXISTS "Revenue_companyId_date_idx";
DROP INDEX IF EXISTS "Expense_companyId_date_idx";
DROP INDEX IF EXISTS "Expense_companyId_approvalStatus_date_idx";
DROP INDEX IF EXISTS "ProjectOperatingCostPlan_companyId_projectId_nextDue_idx";
DROP INDEX IF EXISTS "ProjectOperatingCostDraft_companyId_projectId_status_costDa_idx";
DROP INDEX IF EXISTS "ProjectOperatingCostCorrection_companyId_projectId_createdA_idx";
DROP INDEX IF EXISTS "AuditLog_companyId_createdAt_idx";
DROP INDEX IF EXISTS "AuditLog_companyId_module_action_idx";
DROP INDEX IF EXISTS "AuditLog_companyId_entityType_entityId_idx";
DROP INDEX IF EXISTS "Mechanic_companyId_status_idx";
DROP INDEX IF EXISTS "MaintenanceRequest_companyId_status_requestDate_idx";
DROP INDEX IF EXISTS "WorkshopDailyUpdate_companyId_workDate_createdAt_id_idx";
DROP INDEX IF EXISTS "InventoryItem_companyId_category_idx";
DROP INDEX IF EXISTS "InventoryItem_companyId_status_idx";
DROP INDEX IF EXISTS "InventoryItem_companyId_name_idx";
DROP INDEX IF EXISTS "InventoryMovement_companyId_itemId_date_idx";
DROP INDEX IF EXISTS "InventoryMovement_companyId_movementType_date_idx";
DROP INDEX IF EXISTS "InventoryUsageRequest_companyId_status_createdAt_idx";
DROP INDEX IF EXISTS "InventoryUsageRequest_companyId_itemId_createdAt_idx";
DROP INDEX IF EXISTS "InventoryUsageRequestBatch_companyId_status_createdAt_idx";
DROP INDEX IF EXISTS "InventoryUsageRequestBatchLine_companyId_batchId_status_idx";
DROP INDEX IF EXISTS "MaintenanceUpdate_companyId_maintenanceId_createdAt_idx";
DROP INDEX IF EXISTS "Inspection_companyId_rigId_idx";
DROP INDEX IF EXISTS "Approval_companyId_maintenanceId_idx";
DROP INDEX IF EXISTS "SummaryReport_companyId_reportType_reportDate_idx";
DROP INDEX IF EXISTS "BreakdownReport_companyId_status_createdAt_idx";
DROP INDEX IF EXISTS "SafetyIncident_companyId_state_reportedAt_idx";
DROP INDEX IF EXISTS "SafetyAction_companyId_incidentId_state_idx";
DROP INDEX IF EXISTS "SafetyAction_companyId_ownerId_state_dueDate_idx";
DROP INDEX IF EXISTS "SafetyIncidentEvent_companyId_incidentId_createdAt_idx";
DROP INDEX IF EXISTS "BudgetPlan_companyId_scopeType_isActive_periodStart_periodE_idx";
DROP INDEX IF EXISTS "AlertCenterState_companyId_status_updatedAt_idx";
DROP INDEX IF EXISTS "CopilotChatThread_companyId_userId_updatedAt_idx";
DROP INDEX IF EXISTS "CopilotChatMessage_companyId_threadId_createdAt_idx";

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261203100700_mc_company_leading_indexes';
