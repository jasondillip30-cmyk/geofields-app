-- Wave 2, dec4 spec §3 (Q3 reversed): corrected values on re-import replace the stored value, through ONE audited path.
-- Additive: replaces the body of "DrillingSummary_refuse_update" only. No table, column, data or index change; the BEFORE UPDATE trigger
-- "DrillingSummary_locked" and the BEFORE TRUNCATE guard stay as they are. Safe to re-run.
--
-- A DrillingSummary UPDATE is still refused unless ALL of these hold:
--   1. the transaction set geofields.audited_replace (set_config(..., true) = SET LOCAL: it ends at commit or rollback; a plain session cannot
--      leave it on for later transactions);
--   2. a replace audit entry for THIS row (same company, entityType 'drilling-summary', action 'replace') was written in THIS transaction;
--   3. the match key and the lock fields do not change (id, companyId, projectId, workDate, holeNumber, entrySource, billableAmount,
--      importBatchId, createdAt).
CREATE OR REPLACE FUNCTION "DrillingSummary_refuse_update"() RETURNS trigger AS $$
BEGIN
  IF coalesce(current_setting('geofields.audited_replace', true), '') = '' THEN
    RAISE EXCEPTION 'DrillingSummary rows are locked historical records and cannot be updated' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM "AuditLog" a
    WHERE a."companyId" = OLD."companyId" AND a."entityType" = 'drilling-summary' AND a."entityId" = OLD."id" AND a."action" = 'replace'
      AND a.xmin = pg_current_xact_id()::xid
  ) THEN
    RAISE EXCEPTION 'DrillingSummary audited replace: no replace audit entry for this row in this transaction' USING ERRCODE = '23514';
  END IF;
  IF NEW."id" <> OLD."id" OR NEW."companyId" <> OLD."companyId" OR NEW."projectId" <> OLD."projectId" OR NEW."workDate" <> OLD."workDate"
     OR NEW."holeNumber" IS DISTINCT FROM OLD."holeNumber" OR NEW."entrySource" <> OLD."entrySource" OR NEW."billableAmount" <> OLD."billableAmount"
     OR NEW."importBatchId" <> OLD."importBatchId" OR NEW."createdAt" <> OLD."createdAt" THEN
    RAISE EXCEPTION 'DrillingSummary audited replace may change only the mapped fields' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
