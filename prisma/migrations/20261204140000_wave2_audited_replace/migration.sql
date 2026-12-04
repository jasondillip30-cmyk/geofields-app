-- Wave 2, dec4 spec §3 (Q3 reversed): corrected values on re-import replace the stored value, through ONE audited path.
-- Additive: replaces the body of "DrillingSummary_refuse_update" and adds a BEFORE DELETE guard. No table, column, data or index change; the
-- BEFORE UPDATE trigger "DrillingSummary_locked" and the BEFORE TRUNCATE guard stay as they are. Safe to re-run.
--
-- A DrillingSummary UPDATE is still refused unless ALL of these hold:
--   1. the transaction set geofields.audited_replace to the replace batch id with set_config(..., true) (= SET LOCAL: it ends at commit or
--      rollback; a plain session cannot leave it on for later transactions);
--   2. a replace audit entry for THIS row (same company, entityType 'drilling-summary', action 'replace') was written in THIS transaction,
--      and that entry names the SAME batch (afterValueJson->>'batch' = the GUC value);
--   3. the match key and the lock fields do not change (id, companyId, projectId, workDate, holeNumber, entrySource, billableAmount,
--      importBatchId, sourceRef, createdAt).
-- The function pins search_path (public, pg_temp) and names public."AuditLog", so a temp or user schema cannot shadow the audit table.
-- It stays SECURITY INVOKER.
-- Reads one key of an audit JSON text without ever raising (a malformed audit row elsewhere must not break the check).
CREATE OR REPLACE FUNCTION "DrillingSummary_audit_batch"(doc text) RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN doc::jsonb ->> 'batch';
EXCEPTION WHEN others THEN
  RETURN NULL;
END;
$$;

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

-- Scout I-1: a summary is never deleted row by row either (TRUNCATE is already refused). A project or rig that still has summaries keeps its
-- RESTRICT foreign-key refusal (409 in the API); that check does not delete summary rows, so this guard does not change it. A later
-- undo-from-manifest will need its own audited path.
CREATE OR REPLACE FUNCTION "DrillingSummary_refuse_delete"() RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'DrillingSummary rows are locked historical records and cannot be deleted' USING ERRCODE = '23514';
END;
$$;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'DrillingSummary_no_delete' AND tgrelid = '"DrillingSummary"'::regclass) THEN
    CREATE TRIGGER "DrillingSummary_no_delete" BEFORE DELETE ON "DrillingSummary" FOR EACH ROW EXECUTE FUNCTION "DrillingSummary_refuse_delete"();
  END IF;
END $$;
