// Wave 2 dated rate history (migration 20261204180000_wave2_rate_history), pure parts. SYNTHETIC data only. No database (the unique indexes, the rollback and the routes are in
// test-mc-rate-history-db). Covers: the rate in force across a history (boundaries, overlap, tie rule), pickCardRows (the one line per code that setup/offline/dashboard show),
// and that the migration, rollback, schema and every consumer of the old (projectId, itemCode) unique were changed.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { pickCardRows } from "../src/lib/billing/rate-history";
import { priceReportBillable } from "../src/lib/billing/report-billable";
import { ratesInForce } from "../src/lib/billing/summary-billable";

const root = path.resolve(__dirname, "..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const L = (o: Record<string, unknown>) => ({ id: "", itemCode: "METER_DRILLED", unit: "meter", unitRate: 85, effectiveFrom: null as string | null, effectiveTo: null as string | null, ...o });
const START = "2020-01-01";
const rateOn = (rows: ReturnType<typeof L>[], day: string, code = "METER_DRILLED") => ratesInForce(rows, day, START).filter((r) => r.itemCode === code).map((r) => r.unitRate);

// ---- the rate in force across a history: exactly one line per code ----
const history = [L({ unitRate: 85 }), L({ effectiveFrom: "2021-01-01", unitRate: 90 }), L({ effectiveFrom: "2022-06-01", unitRate: 95 })];
assert.deepEqual([rateOn(history, "2020-01-01"), rateOn(history, "2020-12-31"), rateOn(history, "2021-01-01"), rateOn(history, "2022-05-31"), rateOn(history, "2022-06-01"), rateOn(history, "2030-01-01")], [[85], [85], [90], [90], [95], [95]],
  "open-ended lines: each new start supersedes the previous one from its first day (inclusive), never two at once");
// order of the rows must not change the answer
assert.deepEqual(rateOn([...history].reverse(), "2021-06-01"), [90]);
assert.deepEqual(rateOn(history, "2019-12-31"), [], "before the project start: no line (a NULL-from line starts on the project start)");
// closed windows: after the last window nothing is in force; before the first one nothing either
const closed = [L({ effectiveFrom: "2021-01-01", effectiveTo: "2021-06-30", unitRate: 90 }), L({ effectiveFrom: "2021-07-01", effectiveTo: "2021-12-31", unitRate: 95 })];
assert.deepEqual([rateOn(closed, "2020-12-31"), rateOn(closed, "2021-06-30"), rateOn(closed, "2021-07-01"), rateOn(closed, "2021-12-31"), rateOn(closed, "2022-01-01")], [[], [90], [95], [95], []], "touching windows hand over on the day; ends are inclusive");
// overlap rule: latest start wins; an exception window ends and the earlier open line resumes
const overlap = [L({ unitRate: 85 }), L({ effectiveFrom: "2021-06-01", effectiveTo: "2021-06-30", unitRate: 99 })];
assert.deepEqual([rateOn(overlap, "2021-05-31"), rateOn(overlap, "2021-06-01"), rateOn(overlap, "2021-06-30"), rateOn(overlap, "2021-07-01")], [[85], [99], [99], [85]], "overlap: the latest start wins; the earlier line resumes after the exception window");
const overlap2 = [L({ effectiveFrom: "2021-01-01", effectiveTo: "2021-12-31", unitRate: 90 }), L({ effectiveFrom: "2021-03-01", effectiveTo: "2021-04-30", unitRate: 91 }), L({ effectiveFrom: "2021-04-01", unitRate: 92 })];
assert.deepEqual([rateOn(overlap2, "2021-02-01"), rateOn(overlap2, "2021-03-15"), rateOn(overlap2, "2021-04-15"), rateOn(overlap2, "2021-05-15"), rateOn(overlap2, "2022-01-15")], [[90], [91], [92], [92], [92]], "three overlapping lines: always the latest start, one line");
// tie on the start day: an explicit date beats a NULL start (NULL = project start); the table's indexes forbid every other tie
const tie = [L({ unitRate: 85 }), L({ effectiveFrom: START, unitRate: 86 })];
assert.deepEqual([rateOn(tie, "2020-01-01"), rateOn(tie, "2025-01-01"), rateOn([...tie].reverse(), "2025-01-01")], [[86], [86], [86]], "NULL-from and a line dated exactly the project start: the explicit date wins, in any row order");
// inactive lines are not passed by callers, but codes stay independent
const two = [L({ unitRate: 85 }), L({ itemCode: "WORK_TIME", unit: "hour", unitRate: 40 }), L({ effectiveFrom: "2021-01-01", unitRate: 90 })];
const picked = ratesInForce(two, "2021-02-01", START);
assert.deepEqual(picked.map((r) => [r.itemCode, r.unitRate]).sort(), [["METER_DRILLED", 90], ["WORK_TIME", 40]], "one line per code, codes independent");
assert.deepEqual(ratesInForce([L({ itemCode: "meter drilled", unitRate: 1 }), L({ itemCode: "METER_DRILLED", effectiveFrom: "2021-01-01", unitRate: 2 })], "2021-02-01", START).map((r) => r.unitRate), [2], "codes are normalised before they are grouped");

// ---- pickCardRows: ONE line per code for display and setup ----
const today = "2026-12-04";
const rowsA = [L({ id: "a1", unitRate: 85 }), L({ id: "a2", effectiveFrom: "2021-01-01", unitRate: 90 }), L({ id: "a3", effectiveFrom: "2027-01-01", unitRate: 100 }), L({ id: "w1", itemCode: "WORK_TIME", unit: "hour", unitRate: 40 })];
assert.deepEqual(pickCardRows(rowsA, today, START).map((r) => (r as { id: string }).id), ["a2", "w1"], "the line in force today; a future line does not replace it; original order kept");
assert.deepEqual(pickCardRows(rowsA, "2028-01-01", START).map((r) => (r as { id: string }).id), ["a3", "w1"], "the future line takes over once in force");
const ended = [L({ id: "e1", effectiveFrom: "2021-01-01", effectiveTo: "2021-12-31" }), L({ id: "e2", effectiveFrom: "2022-01-01", effectiveTo: "2022-12-31" })];
assert.equal((pickCardRows(ended, today, START)[0] as { id: string }).id, "e2", "nothing in force: the latest line that already started");
const future = [L({ id: "f2", effectiveFrom: "2031-01-01" }), L({ id: "f1", effectiveFrom: "2030-01-01" })];
assert.equal((pickCardRows(future, today, START)[0] as { id: string }).id, "f1", "all in the future: the earliest");
const tieRows = [L({ id: "n", unitRate: 85 }), L({ id: "d", effectiveFrom: START, unitRate: 86 })];
assert.equal((pickCardRows(tieRows, today, START)[0] as { id: string }).id, "d", "same tie rule as the rate in force");
assert.deepEqual(pickCardRows([L({ id: "only" })], today, START).map((r) => (r as { id: string }).id), ["only"], "no history: the line itself (nothing changes for projects without history)");
assert.deepEqual(pickCardRows([], today, START), []);
assert.deepEqual(pickCardRows([L({ id: "s", effectiveFrom: "2021-01-01" }), L({ id: "x", unitRate: 1 })].map((r) => ({ ...r, effectiveFrom: r.effectiveFrom ? new Date(r.effectiveFrom) : null })), today, START).map((r) => (r as { id: string }).id), ["s"], "Date values work as well as ISO strings");

// ---- the migration, the rollback and the schema ----
const mig = read("prisma/contract-migrations/20261204180000_wave2_rate_history/migration.sql");
const sqlOnly = mig.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
assert.match(sqlOnly, /CREATE UNIQUE INDEX IF NOT EXISTS "ProjectBillingRateItem_project_item_start_key"\s+ON "ProjectBillingRateItem"\("projectId", "itemCode"\) WHERE "effectiveFrom" IS NULL/, "partial unique: one NULL-from line per code");
assert.match(sqlOnly, /CREATE UNIQUE INDEX IF NOT EXISTS "ProjectBillingRateItem_projectId_itemCode_effectiveFrom_key"\s+ON "ProjectBillingRateItem"\("projectId", "itemCode", "effectiveFrom"\)/);
assert.match(sqlOnly, /DROP INDEX IF EXISTS "ProjectBillingRateItem_projectId_itemCode_key"/, "the old unique is dropped, re-runnable");
assert.ok(sqlOnly.indexOf("project_item_start_key") < sqlOnly.indexOf('DROP INDEX IF EXISTS "ProjectBillingRateItem_projectId_itemCode_key"'), "the new unique exists BEFORE the old one goes (never unprotected)");
assert.match(sqlOnly, /SET LOCAL lock_timeout = '5s'/);
assert.doesNotMatch(sqlOnly, /\b(DELETE|UPDATE|TRUNCATE|DROP TABLE|ALTER COLUMN)\b/, "no data is rewritten");
assert.doesNotMatch(sqlOnly, /cfk_|companyId/, "no tenant or cfk object is touched");
const down = read("prisma/rollback/20261204180000_wave2_rate_history.down.sql");
assert.match(down, /ProjectBillingRateItemHistoryArchive/, "rollback archives the extra lines instead of deleting them");
assert.match(down, /CREATE UNIQUE INDEX IF NOT EXISTS "ProjectBillingRateItem_projectId_itemCode_key" ON "ProjectBillingRateItem"\("projectId", "itemCode"\)/);
assert.match(down, /DROP INDEX IF EXISTS "ProjectBillingRateItem_project_item_start_key"/);
assert.match(down, /DELETE FROM "_prisma_migrations" WHERE "migration_name" = '20261204180000_wave2_rate_history'/);
assert.ok(down.indexOf("INSERT INTO") < down.indexOf("CREATE UNIQUE INDEX"), "extra lines are moved out BEFORE the old unique is rebuilt");
const schema = read("prisma/schema.prisma");
const model = schema.slice(schema.indexOf("model ProjectBillingRateItem {"), schema.indexOf("model ProjectChangeOrder {"));
assert.doesNotMatch(model, /@@unique\(\[projectId, itemCode\]\)/, "schema: the (projectId, itemCode) unique is gone");
assert.match(model, /@@unique\(\[projectId, itemCode, effectiveFrom\]\)/);
assert.match(model, /project_item_start_key/, "schema documents the SQL-only partial unique");
const order = fs.readdirSync(path.join(root, "prisma/migrations")).filter((d) => /^\d{14}_/.test(d)).sort();
assert.ok(!order.includes("20261204180000_wave2_rate_history"), "NOT in prisma/migrations: the pre-deploy never applies it");
const contractDirs = fs.readdirSync(path.join(root, "prisma/contract-migrations"));
assert.ok(contractDirs.includes("20261204180000_wave2_rate_history"), "it lives in the pinned contract directory (git mv'd, applied by scripts/migrate-contract.ts from the deployed tree)");
const ctl = read("scripts/lib/contract-migrations.ts");
assert.match(ctl, /RATE_HISTORY = "20261204180000_wave2_rate_history"/);
const names = [...ctl.matchAll(/name: ([A-Z_]+), sha256: "([0-9a-f]{64})"/g)].map((m) => m[1]);
assert.equal(names.length, 3, "three pinned contract steps, rate history last (after 100300/100500)");
assert.equal(names[names.length - 1], "RATE_HISTORY");
{
  const pin = ctl.match(/name: RATE_HISTORY, sha256: "([0-9a-f]{64})"/)![1];
  assert.equal(crypto.createHash("sha256").update(fs.readFileSync(path.join(root, "prisma/contract-migrations/20261204180000_wave2_rate_history/migration.sql"))).digest("hex"), pin, "the pin matches the file");
}

// ---- INACTIVE lines (a removed or archived code) never count: not in force, not on the card while an active line exists ----
const inact = [L({ unitRate: 85, isActive: false }), L({ effectiveFrom: "2021-01-01", unitRate: 90, isActive: false })];
assert.deepEqual([rateOn(inact, "2020-06-01"), rateOn(inact, "2021-06-01")], [[], []], "inactive lines are never in force");
const mixed = [L({ unitRate: 85 }), L({ effectiveFrom: "2021-01-01", unitRate: 90, isActive: false })];
assert.deepEqual([rateOn(mixed, "2020-06-01"), rateOn(mixed, "2021-06-01")], [[85], [85]], "an inactive newer line never supersedes the active one");
const cardLine = (rows: Array<Record<string, unknown>>) => pickCardRows(rows as never, "2026-12-05", START).map((r) => (r as unknown as { unitRate: number }).unitRate);
assert.deepEqual(cardLine(mixed), [85], "the card prefers the active line");
assert.deepEqual(cardLine(inact), [90], "a fully inactive code still gets ONE card line (so setup can show it archived)");
// the other pricers
{
  const rows = [{ itemCode: "METER_DRILLED", unit: "meter", unitRate: 85, effectiveFrom: null, effectiveTo: null, originalCurrency: null, fxRateUsed: null, isActive: false }];
  const act = priceReportBillable({ reportDate: "2026-03-10", projectStart: START, lines: [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 10 }], rates: rows.map((r) => ({ ...r, isActive: true })) as never, metres: 10, contractRatePerM: 0 });
  assert.equal(Number(act.amount), 850, "the same line active prices 10 x 85");
  assert.deepEqual([Number(priceReportBillable({ reportDate: "2026-03-10", projectStart: START, lines: [{ itemCode: "METER_DRILLED", unit: "meter", quantity: 10 }], rates: rows as never, metres: 10, contractRatePerM: 0 }).amount)], [0], "an inactive line never prices a report");
}
// the money routes share the stored-amount helper
for (const f of ["src/app/api/dashboard/summary/summary-handler.ts", "src/app/api/profit/summary/route.ts", "src/app/api/revenue/summary/route.ts", "src/app/api/summary-report/route.ts", "src/app/api/forecasting/route.ts", "src/app/api/alerts-center/route.ts", "src/app/rigs/[rigId]/page.tsx", "src/app/api/spending/drilling-reports/[reportId]/route.ts"]) assert.match(read(f), /withStoredBillableAmounts/, `${f} reads the stored amounts through the shared helper`);

// ---- every consumer of the old unique was fixed ----
const src = (p: string) => read(p);
for (const f of ["src/app/api/projects/route.ts", "src/app/projects/[projectId]/page.tsx", "src/app/api/dashboard/summary/summary-utils.ts", "src/app/api/spending/summary/route.ts", "src/app/api/spending/drilling-reports/summary/route.ts", "src/app/api/offline-drilling/route.ts", "src/lib/offline-drilling-server.ts", "src/lib/drill-report-billable-lines.ts", "src/lib/project-billing-rate-card.ts"]) {
  assert.match(src(f), /pickCardRows|offlineRateRows/, `${f} reduces rate lines to one per code`);
}
for (const f of ["src/app/api/drilling-reports/route.ts", "src/app/api/drilling-reports/[reportId]/route.ts"]) assert.match(src(f), /reportDate: date,\s+projectStart: project\.startDate/, `${f} validates billable lines against the report date`);
assert.doesNotMatch(src("src/lib/project-billing-rate-card.ts"), /deleteMany\(\{\s*where: \{ projectId \}/, "saving the project rate card no longer wipes every line (and the dated history)");
assert.match(src("scripts/lib/rates-import/plan.ts"), /fromKey/, "the import keys lines by start date");
assert.match(src("scripts/lib/rates-import/apply.ts"), /effectiveFrom/, "the import finds its created lines by start date");
for (const f of ["src", "scripts/lib"]) {
  const walk = (d: string): string[] => fs.readdirSync(path.join(root, d), { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(d, e.name)] : []));
  for (const file of walk(f)) assert.doesNotMatch(read(file), /projectId_itemCode(?!_effectiveFrom|_key)/, `${file} must not use the dropped (projectId, itemCode) unique`);
}
// docs
assert.match(read("docs/multi-company-migrations.md"), /20261204180000_wave2_rate_history/, "the migration ordering notes mention it");

console.log("billing rate history lib passed: rate in force across a history (boundaries, overlap, tie rule, any row order); one card line per code; migration (partial unique first, old unique last, no data rewrite, no tenant/cfk object), lossless rollback, schema; every consumer of the old unique fixed");
