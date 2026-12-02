-- CreateIndex
CREATE INDEX "Project_clientId_idx" ON "Project"("clientId");

-- CreateIndex
CREATE INDEX "Project_createdAt_idx" ON "Project"("createdAt");

-- CreateIndex
CREATE INDEX "Project_assignedRigId_idx" ON "Project"("assignedRigId");

-- CreateIndex
CREATE INDEX "Project_backupRigId_idx" ON "Project"("backupRigId");

-- CreateIndex
CREATE INDEX "Rig_status_createdAt_idx" ON "Rig"("status", "createdAt");

-- CreateIndex
CREATE INDEX "Rig_createdAt_idx" ON "Rig"("createdAt");
