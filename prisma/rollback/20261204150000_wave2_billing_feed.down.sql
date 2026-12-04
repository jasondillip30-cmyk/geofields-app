-- Rollback of 20261204150000_wave2_billing_feed (roll the billing-feed code back first). Computed summary amounts are reset to 0 (they are
-- recomputed by a re-import after the feature returns); rate-line effective dates and FX provenance columns are dropped. Safe to re-run.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

-- Restore the 20261204140000 UPDATE rule (billableAmount locked again).
CREATE OR REPLACE FUNCTION "DrillingSummary_refuse_update"() RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
DECLARE
  batch text := coalesce(current_setting('geofields.audited_replace', true), '');
BEGIN
  IF batch = '' THEN
    RAISE EXCEPTION 'DrillingSummary rows are locked historical records and cannot be updated' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public."AuditLog" a
    WHERE a."companyId" = OLD."companyId" AND a."entityType" = 'drilling-summary' AND a."entityId" = OLD."id" AND a."action" = 'replace'
      AND a.xmin = pg_current_xact_id()::xid
      AND public."DrillingSummary_audit_batch"(a."afterValueJson") = batch
  ) THEN
    RAISE EXCEPTION 'DrillingSummary audited replace: no replace audit entry for this row and batch in this transaction' USING ERRCODE = '23514';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."companyId" <> OLD."companyId" OR NEW."projectId" <> OLD."projectId" OR NEW."workDate" <> OLD."workDate"
     OR NEW."holeNumber" IS DISTINCT FROM OLD."holeNumber" OR NEW."entrySource" <> OLD."entrySource" OR NEW."billableAmount" <> OLD."billableAmount"
     OR NEW."importBatchId" <> OLD."importBatchId" OR NEW."sourceRef" IS DISTINCT FROM OLD."sourceRef" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'DrillingSummary audited replace may change only the mapped fields' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

-- Reset computed amounts (the locked trigger is lifted for this one statement only), then restore the original check.
-- Guarded: on a re-run after the 120000 rollback the table is gone and this block does nothing.
DO $$ BEGIN
  IF to_regclass('public."DrillingSummary"') IS NOT NULL THEN
    ALTER TABLE "DrillingSummary" DISABLE TRIGGER "DrillingSummary_locked";
    UPDATE "DrillingSummary" SET "billableAmount" = 0 WHERE "billableAmount" <> 0;
    ALTER TABLE "DrillingSummary" ENABLE TRIGGER "DrillingSummary_locked";
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DrillingSummary_entry_check') THEN
      ALTER TABLE "DrillingSummary" ADD CONSTRAINT "DrillingSummary_entry_check" CHECK ("entrySource" = 'IMPORT' AND "billableAmount" = 0);
    END IF;
    ALTER TABLE "DrillingSummary" DROP CONSTRAINT IF EXISTS "DrillingSummary_billing_check";
    ALTER TABLE "DrillingSummary" DROP COLUMN IF EXISTS "billableBasis";
  END IF;
END $$;

ALTER TABLE "ProjectBillingRateItem" DROP CONSTRAINT IF EXISTS "ProjectBillingRateItem_effective_check";
DROP INDEX IF EXISTS "ProjectBillingRateItem_projectId_itemCode_effectiveFrom_key";
ALTER TABLE "ProjectBillingRateItem" DROP COLUMN IF EXISTS "effectiveFrom", DROP COLUMN IF EXISTS "effectiveTo", DROP COLUMN IF EXISTS "originalAmount",
  DROP COLUMN IF EXISTS "originalCurrency", DROP COLUMN IF EXISTS "fxRate", DROP COLUMN IF EXISTS "fxRateDate", DROP COLUMN IF EXISTS "fxSource";

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261204150000_wave2_billing_feed';
COMMIT;
