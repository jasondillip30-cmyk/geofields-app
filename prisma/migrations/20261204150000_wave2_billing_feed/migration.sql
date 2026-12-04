-- Wave 2, dec4 spec §2: imported rates and contract details feed billing. No invoice, subscription, payment or stock row is created.
-- Expand-only. Existing rows are not rewritten. Safe to re-run.
--
-- 1. ProjectBillingRateItem gets effective dates and FX provenance (all NULLable, so every live row is unchanged):
--    effectiveFrom NULL means "from the project start date" (the spec's default for existing rows, without a backfill), effectiveTo NULL means
--    open-ended. A new unique key (projectId, itemCode, effectiveFrom) is added. The old (projectId, itemCode) key STAYS for now: dropping it is a
--    later contract step, so until then a project has one dated line per item code.
-- 2. DrillingSummary.billableBasis records how billableAmount was computed (LINES, PER_METER, DAY_RATE, LUMP_SUM, NONE); NULL = never priced.
--    The "billableAmount = 0" part of DrillingSummary_entry_check is replaced by "billableAmount >= 0" (the only relaxed rule).
-- 3. The UPDATE trigger function keeps every rule of 20261204140000 and adds "compute once": billableAmount and billableBasis may change only
--    inside the audited replace path AND only when the row was never priced (OLD.billableBasis NULL, or NONE = nothing was billable then) or a
--    measured field changed in the same update. Later rate-card edits never re-price a priced summary.
SET lock_timeout = '5s';
SET statement_timeout = '120s';

ALTER TABLE "ProjectBillingRateItem" ADD COLUMN IF NOT EXISTS "effectiveFrom" DATE;
ALTER TABLE "ProjectBillingRateItem" ADD COLUMN IF NOT EXISTS "effectiveTo" DATE;
ALTER TABLE "ProjectBillingRateItem" ADD COLUMN IF NOT EXISTS "originalAmount" DECIMAL(20,8);
ALTER TABLE "ProjectBillingRateItem" ADD COLUMN IF NOT EXISTS "originalCurrency" TEXT;
ALTER TABLE "ProjectBillingRateItem" ADD COLUMN IF NOT EXISTS "fxRate" DECIMAL(20,8);
ALTER TABLE "ProjectBillingRateItem" ADD COLUMN IF NOT EXISTS "fxRateDate" DATE;
ALTER TABLE "ProjectBillingRateItem" ADD COLUMN IF NOT EXISTS "fxSource" TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS "ProjectBillingRateItem_projectId_itemCode_effectiveFrom_key" ON "ProjectBillingRateItem"("projectId", "itemCode", "effectiveFrom");
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'ProjectBillingRateItem_effective_check') THEN
    ALTER TABLE "ProjectBillingRateItem" ADD CONSTRAINT "ProjectBillingRateItem_effective_check"
      CHECK ("effectiveTo" IS NULL OR "effectiveFrom" IS NULL OR "effectiveTo" >= "effectiveFrom") NOT VALID;
    ALTER TABLE "ProjectBillingRateItem" VALIDATE CONSTRAINT "ProjectBillingRateItem_effective_check";
  END IF;
END $$;

ALTER TABLE "DrillingSummary" ADD COLUMN IF NOT EXISTS "billableBasis" TEXT;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DrillingSummary_billing_check') THEN
    ALTER TABLE "DrillingSummary" ADD CONSTRAINT "DrillingSummary_billing_check" CHECK (
      "entrySource" = 'IMPORT' AND "billableAmount" >= 0
      AND ("billableBasis" IS NULL OR "billableBasis" IN ('LINES', 'PER_METER', 'DAY_RATE', 'LUMP_SUM', 'NONE'))
      AND ("billableBasis" IS NOT NULL OR "billableAmount" = 0));
  END IF;
  -- The new check covers entrySource; only now drop the old one (it forced billableAmount = 0).
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DrillingSummary_entry_check') THEN
    ALTER TABLE "DrillingSummary" DROP CONSTRAINT "DrillingSummary_entry_check";
  END IF;
END $$;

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
     OR NEW."holeNumber" IS DISTINCT FROM OLD."holeNumber" OR NEW."entrySource" <> OLD."entrySource"
     OR NEW."importBatchId" <> OLD."importBatchId" OR NEW."sourceRef" IS DISTINCT FROM OLD."sourceRef" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'DrillingSummary audited replace may change only the mapped fields' USING ERRCODE = '23514';
  END IF;
  -- Compute once: a priced row keeps its amount unless a measured field is corrected in the same update.
  IF (NEW."billableAmount" <> OLD."billableAmount" OR NEW."billableBasis" IS DISTINCT FROM OLD."billableBasis")
     AND OLD."billableBasis" IS NOT NULL AND OLD."billableBasis" <> 'NONE'
     AND NOT (NEW."metres" IS DISTINCT FROM OLD."metres" OR NEW."workHours" IS DISTINCT FROM OLD."workHours"
              OR NEW."fromMeter" IS DISTINCT FROM OLD."fromMeter" OR NEW."toMeter" IS DISTINCT FROM OLD."toMeter"
              OR NEW."packMoveSet" IS DISTINCT FROM OLD."packMoveSet" OR NEW."rigId" IS DISTINCT FROM OLD."rigId") THEN
    RAISE EXCEPTION 'DrillingSummary billable amount is locked once computed (it changes only with a corrected measurement)' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;
