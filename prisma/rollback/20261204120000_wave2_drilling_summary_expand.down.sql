-- Rollback of 20261204120000_wave2_drilling_summary_expand (roll the importer back first). The table holds imported historical
-- summaries only; the sheet and its manifest are the source of truth, so dropping it loses nothing that cannot be re-imported.
-- One transaction (SET LOCAL needs it; run with plain psql -f). Safe to re-run.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

DROP TABLE IF EXISTS "DrillingSummary";
DROP FUNCTION IF EXISTS "DrillingSummary_refuse_update"();
DROP FUNCTION IF EXISTS "DrillingSummary_refuse_truncate"();

DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261204120000_wave2_drilling_summary_expand';
COMMIT;
