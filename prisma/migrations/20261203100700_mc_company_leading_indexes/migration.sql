-- Multi-company phase 2 (spec 1.1 "Index additions"): indexes that start with companyId, so per-company
-- lists, counts and summaries do not scan other companies' rows. Only the ones the spec lists and that no
-- existing index or unique already covers as a leading prefix (47 on 37 tables; Client, InventorySupplier,
-- InventoryLocation, OfflineDrillingSubmission and User(companyId, email) are covered by their uniques).
-- AuditLog: the three company-less indexes are replaced by company-leading ones (spec 1.1).
-- Plain CREATE INDEX (Prisma runs migrations in a transaction, so not CONCURRENTLY): each build takes a SHARE
-- lock on its table (reads continue, writes wait for the build; the tables are small today).
-- Safe to re-run. Rollback: prisma/rollback/20261203100700_mc_company_leading_indexes.down.sql.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '300s';

CREATE INDEX IF NOT EXISTS "User_companyId_role_isActive_idx" ON "User"("companyId", "role", "isActive");
CREATE INDEX IF NOT EXISTS "Project_companyId_status_idx" ON "Project"("companyId", "status");
CREATE INDEX IF NOT EXISTS "Project_companyId_clientId_idx" ON "Project"("companyId", "clientId");
CREATE INDEX IF NOT EXISTS "ProjectBillingRateItem_companyId_projectId_idx" ON "ProjectBillingRateItem"("companyId", "projectId");
CREATE INDEX IF NOT EXISTS "ProjectChangeOrder_companyId_projectId_createdAt_idx" ON "ProjectChangeOrder"("companyId", "projectId", "createdAt");
CREATE INDEX IF NOT EXISTS "ProjectInvoice_companyId_status_issueDate_idx" ON "ProjectInvoice"("companyId", "status", "issueDate");
CREATE INDEX IF NOT EXISTS "ProjectInvoicePayment_companyId_invoiceId_paymentDate_idx" ON "ProjectInvoicePayment"("companyId", "invoiceId", "paymentDate");
CREATE INDEX IF NOT EXISTS "Rig_companyId_status_idx" ON "Rig"("companyId", "status");
CREATE INDEX IF NOT EXISTS "ProjectLaborEntry_companyId_projectId_workDate_idx" ON "ProjectLaborEntry"("companyId", "projectId", "workDate");
CREATE INDEX IF NOT EXISTS "RigUsage_companyId_rigId_startDate_idx" ON "RigUsage"("companyId", "rigId", "startDate");
CREATE INDEX IF NOT EXISTS "DrillReport_companyId_date_idx" ON "DrillReport"("companyId", "date");
CREATE INDEX IF NOT EXISTS "DrillReport_companyId_projectId_date_idx" ON "DrillReport"("companyId", "projectId", "date");
CREATE INDEX IF NOT EXISTS "DrillReportBillableLine_companyId_drillReportId_idx" ON "DrillReportBillableLine"("companyId", "drillReportId");
CREATE INDEX IF NOT EXISTS "Revenue_companyId_date_idx" ON "Revenue"("companyId", "date");
CREATE INDEX IF NOT EXISTS "Expense_companyId_date_idx" ON "Expense"("companyId", "date");
CREATE INDEX IF NOT EXISTS "Expense_companyId_approvalStatus_date_idx" ON "Expense"("companyId", "approvalStatus", "date");
CREATE INDEX IF NOT EXISTS "ProjectOperatingCostPlan_companyId_projectId_nextDue_idx" ON "ProjectOperatingCostPlan"("companyId", "projectId", "nextDue");
CREATE INDEX IF NOT EXISTS "ProjectOperatingCostDraft_companyId_projectId_status_costDa_idx" ON "ProjectOperatingCostDraft"("companyId", "projectId", "status", "costDate");
CREATE INDEX IF NOT EXISTS "ProjectOperatingCostCorrection_companyId_projectId_createdA_idx" ON "ProjectOperatingCostCorrection"("companyId", "projectId", "createdAt");
CREATE INDEX IF NOT EXISTS "AuditLog_companyId_createdAt_idx" ON "AuditLog"("companyId", "createdAt");
CREATE INDEX IF NOT EXISTS "AuditLog_companyId_module_action_idx" ON "AuditLog"("companyId", "module", "action");
CREATE INDEX IF NOT EXISTS "AuditLog_companyId_entityType_entityId_idx" ON "AuditLog"("companyId", "entityType", "entityId");
CREATE INDEX IF NOT EXISTS "Mechanic_companyId_status_idx" ON "Mechanic"("companyId", "status");
CREATE INDEX IF NOT EXISTS "MaintenanceRequest_companyId_status_requestDate_idx" ON "MaintenanceRequest"("companyId", "status", "requestDate");
CREATE INDEX IF NOT EXISTS "WorkshopDailyUpdate_companyId_workDate_createdAt_id_idx" ON "WorkshopDailyUpdate"("companyId", "workDate", "createdAt", "id");
CREATE INDEX IF NOT EXISTS "InventoryItem_companyId_category_idx" ON "InventoryItem"("companyId", "category");
CREATE INDEX IF NOT EXISTS "InventoryItem_companyId_status_idx" ON "InventoryItem"("companyId", "status");
CREATE INDEX IF NOT EXISTS "InventoryItem_companyId_name_idx" ON "InventoryItem"("companyId", "name");
CREATE INDEX IF NOT EXISTS "InventoryMovement_companyId_itemId_date_idx" ON "InventoryMovement"("companyId", "itemId", "date");
CREATE INDEX IF NOT EXISTS "InventoryMovement_companyId_movementType_date_idx" ON "InventoryMovement"("companyId", "movementType", "date");
CREATE INDEX IF NOT EXISTS "InventoryUsageRequest_companyId_status_createdAt_idx" ON "InventoryUsageRequest"("companyId", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "InventoryUsageRequest_companyId_itemId_createdAt_idx" ON "InventoryUsageRequest"("companyId", "itemId", "createdAt");
CREATE INDEX IF NOT EXISTS "InventoryUsageRequestBatch_companyId_status_createdAt_idx" ON "InventoryUsageRequestBatch"("companyId", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "InventoryUsageRequestBatchLine_companyId_batchId_status_idx" ON "InventoryUsageRequestBatchLine"("companyId", "batchId", "status");
CREATE INDEX IF NOT EXISTS "MaintenanceUpdate_companyId_maintenanceId_createdAt_idx" ON "MaintenanceUpdate"("companyId", "maintenanceId", "createdAt");
CREATE INDEX IF NOT EXISTS "Inspection_companyId_rigId_idx" ON "Inspection"("companyId", "rigId");
CREATE INDEX IF NOT EXISTS "Approval_companyId_maintenanceId_idx" ON "Approval"("companyId", "maintenanceId");
CREATE INDEX IF NOT EXISTS "SummaryReport_companyId_reportType_reportDate_idx" ON "SummaryReport"("companyId", "reportType", "reportDate");
CREATE INDEX IF NOT EXISTS "BreakdownReport_companyId_status_createdAt_idx" ON "BreakdownReport"("companyId", "status", "createdAt");
CREATE INDEX IF NOT EXISTS "SafetyIncident_companyId_state_reportedAt_idx" ON "SafetyIncident"("companyId", "state", "reportedAt");
CREATE INDEX IF NOT EXISTS "SafetyAction_companyId_incidentId_state_idx" ON "SafetyAction"("companyId", "incidentId", "state");
CREATE INDEX IF NOT EXISTS "SafetyAction_companyId_ownerId_state_dueDate_idx" ON "SafetyAction"("companyId", "ownerId", "state", "dueDate");
CREATE INDEX IF NOT EXISTS "SafetyIncidentEvent_companyId_incidentId_createdAt_idx" ON "SafetyIncidentEvent"("companyId", "incidentId", "createdAt");
CREATE INDEX IF NOT EXISTS "BudgetPlan_companyId_scopeType_isActive_periodStart_periodE_idx" ON "BudgetPlan"("companyId", "scopeType", "isActive", "periodStart", "periodEnd");
CREATE INDEX IF NOT EXISTS "AlertCenterState_companyId_status_updatedAt_idx" ON "AlertCenterState"("companyId", "status", "updatedAt");
CREATE INDEX IF NOT EXISTS "CopilotChatThread_companyId_userId_updatedAt_idx" ON "CopilotChatThread"("companyId", "userId", "updatedAt");
CREATE INDEX IF NOT EXISTS "CopilotChatMessage_companyId_threadId_createdAt_idx" ON "CopilotChatMessage"("companyId", "threadId", "createdAt");

-- Replaced AuditLog indexes (after their company-leading versions exist).
DROP INDEX IF EXISTS "AuditLog_createdAt_idx";
DROP INDEX IF EXISTS "AuditLog_module_action_idx";
DROP INDEX IF EXISTS "AuditLog_entityType_entityId_idx";
