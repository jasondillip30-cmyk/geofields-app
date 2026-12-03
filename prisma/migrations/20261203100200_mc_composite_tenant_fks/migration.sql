-- Multi-company phase 1, migration B2: composite tenant foreign keys (spec multi-company.md section 1,
-- "Composite FK pattern", and section 2.2 layer 2). For every FK between two tenant tables, add
--   FOREIGN KEY ("companyId", "<fk>") REFERENCES "<Parent>" ("companyId", "id") MATCH SIMPLE
-- so the database itself refuses a row that points at another company's parent (nested connect, a
-- wrong-company id in a request body, a reversal of another company's movement, ...).
--
-- Prisma cannot express these in schema.prisma (a composite relation with a required companyId and an
-- optional parent id is rejected; this is the spec's Phase 0 fallback). So they live only here, named cfk_*.
-- `prisma migrate diff` / `migrate dev` will propose "DROP CONSTRAINT cfk_*": never keep those lines in a
-- new migration. scripts/test-mc-composite-fks.ts fails if any tenant FK lacks its cfk_* companion.
--
-- The existing single-column FKs stay and keep their ON DELETE behaviour (Cascade / SetNull / Restrict).
-- The composite FKs are NO ACTION, checked at the end of the statement, so cascades and SET NULL still work
-- (MATCH SIMPLE skips the check when the parent id is NULL).
-- Added NOT VALID here (no table scan, so the SHARE ROW EXCLUSIVE locks are held only briefly). The scan runs in
-- the NEXT migration (..._mc_validate_composite_tenant_fks), in its own transaction, where validation takes
-- only SHARE UPDATE EXCLUSIVE and does not block reads or writes. New rows are checked from now on.
-- Idempotent: constraints that already exist are skipped. Child (companyId, id) targets come from migration A.

-- Fail fast instead of queueing behind a long-running query (Sentinel F6). Transaction-local:
-- Prisma sends this file as one multi-statement query, so it runs as one implicit transaction.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DO $$
DECLARE r RECORD; cname TEXT;
BEGIN
  FOR r IN SELECT * FROM (VALUES
  ('Approval', 'approverId', 'User'),
  ('Approval', 'maintenanceId', 'MaintenanceRequest'),
  ('AuditLog', 'actorId', 'User'),
  ('BreakdownReport', 'clientId', 'Client'),
  ('BreakdownReport', 'projectId', 'Project'),
  ('BreakdownReport', 'reportedById', 'User'),
  ('BreakdownReport', 'rigId', 'Rig'),
  ('BudgetPlan', 'clientId', 'Client'),
  ('BudgetPlan', 'createdById', 'User'),
  ('BudgetPlan', 'projectId', 'Project'),
  ('BudgetPlan', 'rigId', 'Rig'),
  ('BudgetPlan', 'updatedById', 'User'),
  ('CopilotChatMessage', 'threadId', 'CopilotChatThread'),
  ('CopilotChatThread', 'userId', 'User'),
  ('DrillReport', 'approvedById', 'User'),
  ('DrillReportBillableLine', 'drillReportId', 'DrillReport'),
  ('DrillReport', 'clientId', 'Client'),
  ('DrillReport', 'projectId', 'Project'),
  ('DrillReport', 'rigId', 'Rig'),
  ('DrillReport', 'submittedById', 'User'),
  ('Expense', 'approvedById', 'User'),
  ('Expense', 'clientId', 'Client'),
  ('Expense', 'projectId', 'Project'),
  ('Expense', 'rigId', 'Rig'),
  ('Expense', 'submittedById', 'User'),
  ('Inspection', 'mechanicId', 'Mechanic'),
  ('Inspection', 'rigId', 'Rig'),
  ('InventoryItem', 'compatibleRigId', 'Rig'),
  ('InventoryItem', 'locationId', 'InventoryLocation'),
  ('InventoryItem', 'supplierId', 'InventorySupplier'),
  ('InventoryMovement', 'breakdownReportId', 'BreakdownReport'),
  ('InventoryMovement', 'clientId', 'Client'),
  ('InventoryMovement', 'drillReportId', 'DrillReport'),
  ('InventoryMovement', 'expenseId', 'Expense'),
  ('InventoryMovement', 'itemId', 'InventoryItem'),
  ('InventoryMovement', 'locationFromId', 'InventoryLocation'),
  ('InventoryMovement', 'locationToId', 'InventoryLocation'),
  ('InventoryMovement', 'maintenanceRequestId', 'MaintenanceRequest'),
  ('InventoryMovement', 'performedByUserId', 'User'),
  ('InventoryMovement', 'projectId', 'Project'),
  ('InventoryMovement', 'reversalOfId', 'InventoryMovement'),
  ('InventoryMovement', 'rigId', 'Rig'),
  ('InventoryMovement', 'supplierId', 'InventorySupplier'),
  ('InventoryUsageRequestBatch', 'breakdownReportId', 'BreakdownReport'),
  ('InventoryUsageRequestBatch', 'decidedById', 'User'),
  ('InventoryUsageRequestBatch', 'drillReportId', 'DrillReport'),
  ('InventoryUsageRequestBatchLine', 'batchId', 'InventoryUsageRequestBatch'),
  ('InventoryUsageRequestBatchLine', 'itemId', 'InventoryItem'),
  ('InventoryUsageRequestBatch', 'locationId', 'InventoryLocation'),
  ('InventoryUsageRequestBatch', 'maintenanceRequestId', 'MaintenanceRequest'),
  ('InventoryUsageRequestBatch', 'projectId', 'Project'),
  ('InventoryUsageRequestBatch', 'requestedById', 'User'),
  ('InventoryUsageRequestBatch', 'rigId', 'Rig'),
  ('InventoryUsageRequest', 'breakdownReportId', 'BreakdownReport'),
  ('InventoryUsageRequest', 'decidedById', 'User'),
  ('InventoryUsageRequest', 'drillReportId', 'DrillReport'),
  ('InventoryUsageRequest', 'itemId', 'InventoryItem'),
  ('InventoryUsageRequest', 'locationId', 'InventoryLocation'),
  ('InventoryUsageRequest', 'maintenanceRequestId', 'MaintenanceRequest'),
  ('InventoryUsageRequest', 'projectId', 'Project'),
  ('InventoryUsageRequest', 'requestedById', 'User'),
  ('InventoryUsageRequest', 'rigId', 'Rig'),
  ('MaintenanceRequest', 'breakdownReportId', 'BreakdownReport'),
  ('MaintenanceRequest', 'clientId', 'Client'),
  ('MaintenanceRequest', 'mechanicId', 'Mechanic'),
  ('MaintenanceRequest', 'projectId', 'Project'),
  ('MaintenanceRequest', 'rigId', 'Rig'),
  ('MaintenanceUpdate', 'actorUserId', 'User'),
  ('MaintenanceUpdate', 'maintenanceId', 'MaintenanceRequest'),
  ('Project', 'assignedRigId', 'Rig'),
  ('Project', 'backupRigId', 'Rig'),
  ('ProjectBillingRateItem', 'projectId', 'Project'),
  ('ProjectChangeOrder', 'projectId', 'Project'),
  ('Project', 'clientId', 'Client'),
  ('ProjectInvoicePayment', 'invoiceId', 'ProjectInvoice'),
  ('ProjectInvoice', 'projectId', 'Project'),
  ('ProjectLaborEntry', 'createdByUserId', 'User'),
  ('ProjectLaborEntry', 'projectId', 'Project'),
  ('ProjectLaborEntry', 'rigId', 'Rig'),
  ('ProjectOperatingCostCorrection', 'expenseId', 'Expense'),
  ('ProjectOperatingCostDraft', 'expenseId', 'Expense'),
  ('ProjectOperatingCostDraft', 'planId', 'ProjectOperatingCostPlan'),
  ('ProjectOperatingCostPlan', 'projectId', 'Project'),
  ('Revenue', 'clientId', 'Client'),
  ('Revenue', 'projectId', 'Project'),
  ('Revenue', 'rigId', 'Rig'),
  ('RigUsage', 'clientId', 'Client'),
  ('RigUsage', 'projectId', 'Project'),
  ('RigUsage', 'rigId', 'Rig'),
  ('SafetyAction', 'incidentId', 'SafetyIncident'),
  ('SafetyAction', 'ownerId', 'User'),
  ('SafetyIncident', 'breakdownReportId', 'BreakdownReport'),
  ('SafetyIncidentEvent', 'actorId', 'User'),
  ('SafetyIncidentEvent', 'incidentId', 'SafetyIncident'),
  ('SafetyIncident', 'maintenanceRequestId', 'MaintenanceRequest'),
  ('SafetyIncident', 'projectId', 'Project'),
  ('SafetyIncident', 'reportedById', 'User'),
  ('SafetyIncident', 'rigId', 'Rig'),
  ('SummaryReport', 'projectId', 'Project'),
  ('WorkshopDailyUpdate', 'authorId', 'User'),
  ('WorkshopDailyUpdate', 'maintenanceRequestId', 'MaintenanceRequest'),
  ('WorkshopDailyUpdate', 'rigId', 'Rig')
  ) AS v(child, col, parent) LOOP
    cname := 'cfk_' || r.child || '_' || r.col;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = cname AND conrelid = format('%I', r.child)::regclass) THEN
      EXECUTE format(
        'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("companyId", %I) REFERENCES %I ("companyId", "id") MATCH SIMPLE ON DELETE NO ACTION ON UPDATE NO ACTION NOT VALID',
        r.child, cname, r.col, r.parent);
    END IF;
  END LOOP;
END $$;
