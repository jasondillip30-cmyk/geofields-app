#!/usr/bin/env bash
# Tests prisma/migrations/*_drillreport_unique_plod_key on a scratch DB on the throwaway PG at 127.0.0.1:55720 ONLY (synthetic rows).
# Cases: clean DB -> index built and enforced; duplicates present -> migration FAILS, changes nothing; after a manual dedupe -> applies.
set -uo pipefail
PORT=55720; DB=geofields_plod_key_migration_test
NAME=$(ls prisma/migrations | grep drillreport_unique_plod_key || true)
URL="postgresql://forgeqa@127.0.0.1:$PORT/$DB"
psql_() { psql -q -t -A -h 127.0.0.1 -p $PORT -U forgeqa -d "$DB" -v ON_ERROR_STOP=1 "$@"; }
fail=0; check() { if [ "$2" = "$3" ]; then echo "ok   $1"; else echo "FAIL $1 (got '$2', want '$3')"; fail=1; fi; }
psql -q -h 127.0.0.1 -p $PORT -U forgeqa -d postgres -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" -c "CREATE DATABASE $DB" >/dev/null || exit 90
[ -n "$NAME" ] || { echo "FAIL migration directory *_drillreport_unique_plod_key is missing"; exit 1; }
DATABASE_URL=$URL npx prisma migrate deploy >/dev/null 2>&1; check "clean DB: migrate deploy succeeds" $? 0
check "clean DB: index exists" "$(psql_ -c "SELECT count(*) FROM pg_indexes WHERE indexname='DrillReport_plod_key_unique'")" 1
psql_ >/dev/null <<'SQL'
INSERT INTO "Client"(id,name,"updatedAt") VALUES ('c1','C',now());
INSERT INTO "Rig"(id,"rigCode","serialNumber",model,status,"updatedAt") VALUES ('r1','R','R','M','ACTIVE',now());
INSERT INTO "Project"(id,name,"clientId",location,"startDate",status,"updatedAt") VALUES ('p1','P','c1','L',now(),'ACTIVE',now());
SQL
ins() { psql_ -c "INSERT INTO \"DrillReport\"(id,date,shift,\"clientId\",\"projectId\",\"rigId\",\"holeNumber\",\"areaLocation\",\"fromMeter\",\"toMeter\",\"totalMetersDrilled\",\"workHours\",\"updatedAt\") VALUES ('$1','$2',$3,'c1','p1','r1','$4','A',0,1,1,1,now())" >/dev/null 2>&1; }
ins a1 2026-11-12 "'DAY'" "H-1"; check "first plod inserts" $? 0
ins a2 2026-11-12 "'DAY'" " h-1 "; check "same key (case/space variant) is rejected" $? 1
ins a3 "2026-11-12 15:30" "'DAY'" "H-1"; check "same key (same UTC day, other time) is rejected" $? 1
ins a4 2026-11-12 "'NIGHT'" "H-1"; check "other shift is allowed" $? 0
ins a5 2026-11-13 "'DAY'" "H-1"; check "other day is allowed" $? 0
ins a6 2026-11-12 "'DAY'" "H-2"; check "other hole is allowed" $? 0
ins a7 2026-11-12 NULL "H-9"; ins a8 2026-11-12 NULL "H-9"; check "legacy rows without a shift are not constrained" "$(psql_ -c "SELECT count(*) FROM \"DrillReport\" WHERE \"holeNumber\"='H-9'")" 2
# Duplicates present: put the DB back to the pre-migration state, add a duplicate group, and run the real migrate deploy.
psql_ >/dev/null -c "DROP INDEX \"DrillReport_plod_key_unique\"" -c "DELETE FROM _prisma_migrations WHERE migration_name='$NAME'"
ins d1 2026-11-12 "'DAY'" "H-1"; check "pre-migration state accepts a duplicate" $? 0
before=$(psql_ -c "SELECT count(*) FROM \"DrillReport\"")
out=$(DATABASE_URL=$URL npx prisma migrate deploy 2>&1); rc=$?
check "duplicates present: migrate deploy FAILS" $((rc != 0)) 1
echo "$out" | grep -q "duplicate plod" ; check "duplicates present: the error says why" $? 0
check "duplicates present: no row changed" "$(psql_ -c "SELECT count(*) FROM \"DrillReport\"")" "$before"
check "duplicates present: no index left behind" "$(psql_ -c "SELECT count(*) FROM pg_indexes WHERE indexname='DrillReport_plod_key_unique'")" 0
# After a manual dedupe (what the runbook does, by hand) the same migration applies.
psql_ >/dev/null -c "DELETE FROM \"DrillReport\" WHERE id='d1'"
DATABASE_URL=$URL npx prisma migrate resolve --rolled-back "$NAME" >/dev/null 2>&1
DATABASE_URL=$URL npx prisma migrate deploy >/dev/null 2>&1; check "after dedupe: migrate deploy succeeds" $? 0
ins d2 2026-11-12 "'DAY'" "H-1"; check "after dedupe: duplicate rejected again" $? 1
psql -q -h 127.0.0.1 -p $PORT -U forgeqa -d postgres -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" >/dev/null
[ $fail = 0 ] && echo "plod key migration test passed" || { echo "plod key migration test FAILED"; exit 1; }
