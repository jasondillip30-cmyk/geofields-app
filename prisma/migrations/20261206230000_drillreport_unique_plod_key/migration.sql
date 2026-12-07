-- OP-1 (Scout SIQT-41): one plod per project + hole + work day (UTC) + shift, enforced by the database.
-- The application already serialises creates and edits per project + hole with an advisory lock; this index is the backstop.
--
-- Key: ("projectId", lower(btrim("holeNumber")), "date"::date, "shift"), only where "shift" is set. Legacy rows without a
-- shift are not constrained (the app does not de-duplicate them either). Prisma cannot express an expression/partial index in
-- schema.prisma, so this index lives only in this migration (see the comment on model DrillReport).
--
-- THIS MIGRATION NEVER DELETES OR MERGES ROWS. If duplicate plods already exist it stops with an error and changes nothing;
-- dedupe them first (reviewed by hand, Jason's approval), then re-run. Run it with a direct (non-pooled) connection.
-- CREATE UNIQUE INDEX (not CONCURRENTLY: Prisma runs migrations in a transaction) blocks every INSERT/UPDATE/DELETE on
-- "DrillReport" until it finishes; reads continue. At current size (26 rows) that is milliseconds; run it in a quiet moment anyway.
-- If this migration fails (for example the duplicate check above refuses), Prisma records it as failed and blocks later deploys:
-- fix the data, then `npx prisma migrate resolve --rolled-back 20261206230000_drillreport_unique_plod_key` and deploy again.

DO $$
DECLARE
  dup_groups integer;
  dup_rows integer;
  sample text;
BEGIN
  SELECT count(*), coalesce(sum(n), 0),
         (SELECT string_agg(format('%s | hole %s | %s | %s | %s rows', "projectId", hole, day, shift, n), E'\n')
            FROM (SELECT "projectId", lower(btrim("holeNumber")) AS hole, "date"::date AS day, shift, count(*) AS n
                    FROM "DrillReport" WHERE shift IS NOT NULL
                   GROUP BY 1, 2, 3, 4 HAVING count(*) > 1 ORDER BY 1, 2, 3, 4 LIMIT 10) s)
    INTO dup_groups, dup_rows, sample
    FROM (SELECT count(*) AS n FROM "DrillReport" WHERE shift IS NOT NULL
           GROUP BY "projectId", lower(btrim("holeNumber")), "date"::date, shift HAVING count(*) > 1) g;
  IF dup_groups > 0 THEN
    RAISE EXCEPTION 'OP-1 migration refused: % duplicate plod groups (% rows) share project + hole + day + shift. Nothing was changed. Dedupe them first, then re-run. First groups:%', dup_groups, dup_rows, E'\n' || sample
      USING ERRCODE = 'unique_violation';
  END IF;
END $$;

CREATE UNIQUE INDEX "DrillReport_plod_key_unique"
  ON "DrillReport" ("projectId", (lower(btrim("holeNumber"))), (("date")::date), "shift")
  WHERE "shift" IS NOT NULL;
