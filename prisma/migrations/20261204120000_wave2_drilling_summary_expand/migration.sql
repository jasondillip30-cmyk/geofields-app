-- Wave 2 item 3: DrillingSummary (historical drilling summaries imported from charge/metre sheets). EXPAND-ONLY: one new table, nothing
-- existing is touched (no column, constraint or index on any existing table; the Project, Rig and Company models only gain a Prisma
-- back-relation, which has no SQL). It is a tenant table created after the backfill, like UserInvite and JoinLink: companyId NOT NULL, NO default.
-- SHIPS AFTER WAVE 1: apply after Wave 1 is live; it has no dependency on the contract step (100300, 100500) and works before or after it.
-- Never apply it to production before Wave 1. Idempotent. Rollback: prisma/rollback/20261204120000_wave2_drilling_summary_expand.down.sql.
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '120s';

CREATE TABLE IF NOT EXISTS "DrillingSummary" (
    "id" TEXT NOT NULL,
    "companyId" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "rigId" TEXT,
    "workDate" DATE NOT NULL,
    "holeNumber" TEXT,
    "plodRef" TEXT,
    "areaLocation" TEXT,
    "fromMeter" DECIMAL(10,2),
    "toMeter" DECIMAL(10,2),
    "metres" DECIMAL(10,2),
    "workHours" DECIMAL(8,2),
    "packMoveSet" DECIMAL(8,2),
    "billableAmount" DECIMAL(14,2) NOT NULL DEFAULT 0,
    "entrySource" TEXT NOT NULL DEFAULT 'IMPORT',
    "importBatchId" TEXT NOT NULL,
    "sourceRef" TEXT NOT NULL,
    "naturalKey" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DrillingSummary_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "DrillingSummary_companyId_id_key" ON "DrillingSummary"("companyId", "id");
CREATE UNIQUE INDEX IF NOT EXISTS "DrillingSummary_companyId_projectId_naturalKey_key" ON "DrillingSummary"("companyId", "projectId", "naturalKey");
CREATE INDEX IF NOT EXISTS "DrillingSummary_companyId_projectId_workDate_idx" ON "DrillingSummary"("companyId", "projectId", "workDate");
CREATE INDEX IF NOT EXISTS "DrillingSummary_companyId_importBatchId_idx" ON "DrillingSummary"("companyId", "importBatchId");

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DrillingSummary_companyId_fkey') THEN
    ALTER TABLE "DrillingSummary" ADD CONSTRAINT "DrillingSummary_companyId_fkey" FOREIGN KEY ("companyId") REFERENCES "Company"("id") ON DELETE RESTRICT ON UPDATE RESTRICT;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DrillingSummary_projectId_fkey') THEN
    ALTER TABLE "DrillingSummary" ADD CONSTRAINT "DrillingSummary_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DrillingSummary_rigId_fkey') THEN
    ALTER TABLE "DrillingSummary" ADD CONSTRAINT "DrillingSummary_rigId_fkey" FOREIGN KEY ("rigId") REFERENCES "Rig"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
  END IF;
END $$;

-- Composite tenant FKs (Sentinel F7 pattern, listed for scripts/lib/cfk-guard.ts): a summary's project and rig must be in the same company.
-- The table is new, so the constraints are added VALID directly.
DO $$
DECLARE r RECORD; cname TEXT;
BEGIN
  FOR r IN SELECT * FROM (VALUES
  ('DrillingSummary', 'projectId', 'Project'),
  ('DrillingSummary', 'rigId', 'Rig')
  ) AS v(child, col, parent) LOOP
    cname := 'cfk_' || r.child || '_' || r.col;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = cname AND conrelid = format('%I', r.child)::regclass) THEN
      EXECUTE format(
        'ALTER TABLE %I ADD CONSTRAINT %I FOREIGN KEY ("companyId", %I) REFERENCES %I ("companyId", "id") MATCH SIMPLE ON DELETE NO ACTION ON UPDATE NO ACTION',
        r.child, cname, r.col, r.parent);
    END IF;
  END LOOP;
END $$;

-- An imported summary is what it says it is: imported, no billing, sane numbers. The importer checks the same rules first.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DrillingSummary_entry_check') THEN
    ALTER TABLE "DrillingSummary" ADD CONSTRAINT "DrillingSummary_entry_check" CHECK ("entrySource" = 'IMPORT' AND "billableAmount" = 0);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'DrillingSummary_numbers_check') THEN
    ALTER TABLE "DrillingSummary" ADD CONSTRAINT "DrillingSummary_numbers_check" CHECK (
      ("fromMeter" IS NULL OR "fromMeter" >= 0) AND ("toMeter" IS NULL OR "toMeter" >= 0) AND ("metres" IS NULL OR "metres" >= 0)
      AND ("workHours" IS NULL OR "workHours" >= 0) AND ("packMoveSet" IS NULL OR "packMoveSet" >= 0)
      AND ("fromMeter" IS NULL OR "toMeter" IS NULL OR "toMeter" >= "fromMeter"));
  END IF;
END $$;

-- Locked: a summary is never edited after import (delete stays possible for the later undo-from-manifest).
CREATE OR REPLACE FUNCTION "DrillingSummary_refuse_update"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'DrillingSummary rows are locked historical records and cannot be updated' USING ERRCODE = '23514';
END;
$$ LANGUAGE plpgsql;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'DrillingSummary_locked' AND tgrelid = '"DrillingSummary"'::regclass) THEN
    CREATE TRIGGER "DrillingSummary_locked" BEFORE UPDATE ON "DrillingSummary" FOR EACH ROW EXECUTE FUNCTION "DrillingSummary_refuse_update"();
  END IF;
END $$;

-- TRUNCATE bypasses the row-level UPDATE lock; refuse it at statement level too (delete of individual rows stays possible).
CREATE OR REPLACE FUNCTION "DrillingSummary_refuse_truncate"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'DrillingSummary rows are locked historical records and cannot be truncated' USING ERRCODE = '23514';
END;
$$ LANGUAGE plpgsql;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_trigger WHERE tgname = 'DrillingSummary_no_truncate' AND tgrelid = '"DrillingSummary"'::regclass) THEN
    CREATE TRIGGER "DrillingSummary_no_truncate" BEFORE TRUNCATE ON "DrillingSummary" FOR EACH STATEMENT EXECUTE FUNCTION "DrillingSummary_refuse_truncate"();
  END IF;
END $$;
