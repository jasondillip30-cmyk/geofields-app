-- Rollback of 20261204140000_wave2_audited_replace (roll the replace code back first): restore the refuse-always UPDATE lock from
-- 20261204120000_wave2_drilling_summary_expand and drop the BEFORE DELETE guard. Rows already replaced keep their values; the old values stay in the audit log. Safe to re-run.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE OR REPLACE FUNCTION "DrillingSummary_refuse_update"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'DrillingSummary rows are locked historical records and cannot be updated' USING ERRCODE = '23514';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "DrillingSummary_no_delete" ON "DrillingSummary";
DROP FUNCTION IF EXISTS "DrillingSummary_refuse_delete"();
DROP FUNCTION IF EXISTS "DrillingSummary_audit_batch"(text);

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261204140000_wave2_audited_replace';
COMMIT;
