-- Rollback of 20261203100400_mc_company_scoped_uniques: global uniques back, per-company ones dropped.
-- Fails (and changes nothing) if two companies already share a value: that is only possible once company #2 exists,
-- after which this rollback is no longer an option. Safe to re-run.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE UNIQUE INDEX IF NOT EXISTS "User_email_key" ON "User"("email");
CREATE UNIQUE INDEX IF NOT EXISTS "Client_name_key" ON "Client"("name");
CREATE UNIQUE INDEX IF NOT EXISTS "ProjectInvoice_invoiceNumber_key" ON "ProjectInvoice"("invoiceNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "Rig_rigCode_key" ON "Rig"("rigCode");
CREATE UNIQUE INDEX IF NOT EXISTS "Rig_serialNumber_key" ON "Rig"("serialNumber");
CREATE UNIQUE INDEX IF NOT EXISTS "Mechanic_email_key" ON "Mechanic"("email");
CREATE UNIQUE INDEX IF NOT EXISTS "MaintenanceRequest_requestCode_key" ON "MaintenanceRequest"("requestCode");
CREATE UNIQUE INDEX IF NOT EXISTS "InventorySupplier_name_key" ON "InventorySupplier"("name");
CREATE UNIQUE INDEX IF NOT EXISTS "InventoryLocation_name_key" ON "InventoryLocation"("name");
CREATE UNIQUE INDEX IF NOT EXISTS "InventoryItem_sku_key" ON "InventoryItem"("sku");
CREATE UNIQUE INDEX IF NOT EXISTS "AlertCenterState_alertKey_key" ON "AlertCenterState"("alertKey");

DROP INDEX IF EXISTS "User_companyId_email_key";
DROP INDEX IF EXISTS "Client_companyId_name_key";
DROP INDEX IF EXISTS "ProjectInvoice_companyId_invoiceNumber_key";
DROP INDEX IF EXISTS "Rig_companyId_rigCode_key";
DROP INDEX IF EXISTS "Rig_companyId_serialNumber_key";
DROP INDEX IF EXISTS "Mechanic_companyId_email_key";
DROP INDEX IF EXISTS "MaintenanceRequest_companyId_requestCode_key";
DROP INDEX IF EXISTS "InventorySupplier_companyId_name_key";
DROP INDEX IF EXISTS "InventoryLocation_companyId_name_key";
DROP INDEX IF EXISTS "InventoryItem_companyId_sku_key";
DROP INDEX IF EXISTS "AlertCenterState_companyId_alertKey_key";

DO $$
BEGIN
  -- Guarded so a re-run after the older downs (companyId already gone) is a no-op.
  IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'AppSetting' AND column_name = 'companyId') THEN
    CREATE UNIQUE INDEX IF NOT EXISTS "AppSetting_companyId_key_key" ON "AppSetting"("companyId", "key");
  END IF;
  IF (SELECT array_agg(a.attname::text ORDER BY k.o)
      FROM pg_constraint c, unnest(c.conkey) WITH ORDINALITY k(n, o), pg_attribute a
      WHERE c.conname = 'AppSetting_pkey' AND a.attrelid = c.conrelid AND a.attnum = k.n) <> ARRAY['key'] THEN
    ALTER TABLE "AppSetting" DROP CONSTRAINT "AppSetting_pkey", ADD CONSTRAINT "AppSetting_pkey" PRIMARY KEY ("key");
  END IF;
END $$;

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261203100400_mc_company_scoped_uniques';
