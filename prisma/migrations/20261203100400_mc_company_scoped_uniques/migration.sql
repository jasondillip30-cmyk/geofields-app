-- Multi-company phase 1, migration C: business uniques become per company (Sentinel F3; Jason 12:45 CST:
-- company code + email + password, one email may belong to several companies). Spec section 5 step 5 order:
-- create the new (companyId, x) unique indexes first, then drop the old global ones.
-- Kept global on purpose: Company.code, Company.blobPrefix, Role.name, cuid ids, and single-column uniques on
-- global cuid references (InventoryMovement.reversalOfId, ProjectOperatingCostCorrection.expenseId).
-- AppSetting's primary key becomes (companyId, key). Idempotent: IF [NOT] EXISTS everywhere, PK swap guarded.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE UNIQUE INDEX IF NOT EXISTS "User_companyId_email_key" ON "User"("companyId", "email");
CREATE UNIQUE INDEX IF NOT EXISTS "Client_companyId_name_key" ON "Client"("companyId", "name");
CREATE UNIQUE INDEX IF NOT EXISTS "ProjectInvoice_companyId_invoiceNumber_key" ON "ProjectInvoice"("companyId", "invoiceNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "Rig_companyId_rigCode_key" ON "Rig"("companyId", "rigCode");
CREATE UNIQUE INDEX IF NOT EXISTS "Rig_companyId_serialNumber_key" ON "Rig"("companyId", "serialNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "Mechanic_companyId_email_key" ON "Mechanic"("companyId", "email");
CREATE UNIQUE INDEX IF NOT EXISTS "MaintenanceRequest_companyId_requestCode_key" ON "MaintenanceRequest"("companyId", "requestCode");
CREATE UNIQUE INDEX IF NOT EXISTS "InventorySupplier_companyId_name_key" ON "InventorySupplier"("companyId", "name");
CREATE UNIQUE INDEX IF NOT EXISTS "InventoryLocation_companyId_name_key" ON "InventoryLocation"("companyId", "name");
CREATE UNIQUE INDEX IF NOT EXISTS "InventoryItem_companyId_sku_key" ON "InventoryItem"("companyId", "sku");
CREATE UNIQUE INDEX IF NOT EXISTS "AlertCenterState_companyId_alertKey_key" ON "AlertCenterState"("companyId", "alertKey");

DROP INDEX IF EXISTS "User_email_key";
DROP INDEX IF EXISTS "Client_name_key";
DROP INDEX IF EXISTS "ProjectInvoice_invoiceNumber_key";
DROP INDEX IF EXISTS "Rig_rigCode_key";
DROP INDEX IF EXISTS "Rig_serialNumber_key";
DROP INDEX IF EXISTS "Mechanic_email_key";
DROP INDEX IF EXISTS "MaintenanceRequest_requestCode_key";
DROP INDEX IF EXISTS "InventorySupplier_name_key";
DROP INDEX IF EXISTS "InventoryLocation_name_key";
DROP INDEX IF EXISTS "InventoryItem_sku_key";
DROP INDEX IF EXISTS "AlertCenterState_alertKey_key";

-- AppSetting: primary key (key) -> (companyId, key); the separate (companyId, key) unique from migration A goes.
DO $$
BEGIN
  IF (SELECT array_agg(a.attname::text ORDER BY k.o)
      FROM pg_constraint c, unnest(c.conkey) WITH ORDINALITY k(n, o), pg_attribute a
      WHERE c.conname = 'AppSetting_pkey' AND a.attrelid = c.conrelid AND a.attnum = k.n) <> ARRAY['companyId', 'key'] THEN
    ALTER TABLE "AppSetting" DROP CONSTRAINT "AppSetting_pkey", ADD CONSTRAINT "AppSetting_pkey" PRIMARY KEY ("companyId", "key");
  END IF;
END $$;
DROP INDEX IF EXISTS "AppSetting_companyId_key_key";
