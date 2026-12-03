-- CreateIndex
CREATE INDEX "BreakdownReport_createdAt_id_idx" ON "BreakdownReport"("createdAt", "id");

-- CreateIndex
CREATE INDEX "BreakdownReport_projectId_createdAt_idx" ON "BreakdownReport"("projectId", "createdAt");

-- CreateIndex
CREATE INDEX "BreakdownReport_rigId_createdAt_idx" ON "BreakdownReport"("rigId", "createdAt");

-- CreateIndex
CREATE INDEX "DrillReport_date_createdAt_id_idx" ON "DrillReport"("date", "createdAt", "id");

-- CreateIndex
CREATE INDEX "DrillReport_projectId_date_idx" ON "DrillReport"("projectId", "date");

-- CreateIndex
CREATE INDEX "DrillReport_rigId_date_idx" ON "DrillReport"("rigId", "date");

-- CreateIndex
CREATE INDEX "DrillReport_clientId_date_idx" ON "DrillReport"("clientId", "date");

-- CreateIndex
CREATE INDEX "DrillReport_approvalStatus_date_idx" ON "DrillReport"("approvalStatus", "date");

-- CreateIndex
CREATE INDEX "Expense_date_createdAt_id_idx" ON "Expense"("date", "createdAt", "id");

-- CreateIndex
CREATE INDEX "Expense_projectId_date_idx" ON "Expense"("projectId", "date");

-- CreateIndex
CREATE INDEX "Expense_rigId_date_idx" ON "Expense"("rigId", "date");

-- CreateIndex
CREATE INDEX "Expense_clientId_date_idx" ON "Expense"("clientId", "date");

-- CreateIndex
CREATE INDEX "Expense_approvalStatus_date_idx" ON "Expense"("approvalStatus", "date");

-- CreateIndex
CREATE INDEX "RigUsage_rigId_startDate_idx" ON "RigUsage"("rigId", "startDate");

