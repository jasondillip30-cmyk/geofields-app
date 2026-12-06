// Operator scripts: suspend-company (dry-run default, --apply writes SUSPENDED + audit; GeoFields needs --force)
// and companies-created-per-day (SELECT only). After a suspend, members are refused by the existing
// non-ACTIVE company check (company_inactive). Local disposable Postgres, synthetic data only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import fs from "node:fs";
import { PrismaClient } from "@prisma/client";

import { resolveActiveSessionToken } from "../src/lib/auth/active-session";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { memberFixtures } from "./lib/mc-member-fixtures";
import { listCompaniesCreatedSince, parseCreatedPerDayArgs } from "./lib/companies-created-per-day";
import { parseSuspendArgs, suspendCompany } from "./lib/suspend-company";
import { unsuspendCompany } from "./lib/unsuspend-company";

function parseGuard() {
  assert.deepEqual(parseSuspendArgs([]), { company: null, reason: null, apply: false, force: false });
  assert.deepEqual(parseSuspendArgs(["--company", "acme", "--reason", "abuse"]), { company: "acme", reason: "abuse", apply: false, force: false });
  assert.deepEqual(parseSuspendArgs(["--id", "cmp_x", "--reason", "r", "--apply", "--force"]), { company: "cmp_x", reason: "r", apply: true, force: true });
  assert.deepEqual(parseSuspendArgs(["--code", "acme", "--reason", "r"]), { company: "acme", reason: "r", apply: false, force: false });
  assert.throws(() => parseSuspendArgs(["--oops"]), /Unknown option/);
  assert.deepEqual(parseCreatedPerDayArgs([]), { days: 1 });
  assert.deepEqual(parseCreatedPerDayArgs(["--days", "7"]), { days: 7 });
  assert.throws(() => parseCreatedPerDayArgs(["--days", "0"]), /days/);
  assert.throws(() => parseCreatedPerDayArgs(["--write"]), /Unknown option/);
}

function sourceIsReadOnly(file: string) {
  const text = fs.readFileSync(file, "utf8");
  assert.doesNotMatch(text, /\b(create|update|delete|upsert|deleteMany|updateMany|createMany|\$executeRaw|\$executeRawUnsafe)\s*[\.<(`]/);
  assert.doesNotMatch(text, /\b(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|DROP)\b/i);
}

async function fingerprint(db: PrismaClient) {
  const [company, audit] = await Promise.all([
    db.$queryRaw<{ n: bigint; fp: string }[]>`SELECT count(*) AS n, coalesce(md5(string_agg(id || status || COALESCE("lockedReason"::text, '') || "updatedAt"::text, ',' ORDER BY id)), '') AS fp FROM "Company"`,
    db.auditLog.count()
  ]);
  return { n: Number(company[0].n), fp: company[0].fp, audit };
}

async function main() {
  parseGuard();
  sourceIsReadOnly("scripts/lib/companies-created-per-day.ts");
  sourceIsReadOnly("scripts/companies-created-per-day.ts");
  assert.match(fs.readFileSync("scripts/suspend-company.ts", "utf8"), /assertLocalDb\s*\(/);
  assert.match(fs.readFileSync("scripts/unsuspend-company.ts", "utf8"), /assertLocalDb\s*\(/);
  assert.match(fs.readFileSync("scripts/companies-created-per-day.ts", "utf8"), /assertLocalDb\s*\(/);

  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = randomBytes(32).toString("hex");
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");

    const acme = await fx.company("cmp_sc_acme", "Acme Drilling");
    const field = await fx.member(acme, "sc-field", "FIELD");
    const token = await fx.token(field.id);
    assert.equal((await resolveActiveSessionToken(token)).status, "active");

    await assert.rejects(suspendCompany(base, { company: "", reason: "abuse", apply: true, force: false }), /--company/);
    await assert.rejects(suspendCompany(base, { company: acme, reason: "  ", apply: true, force: false }), /--reason/);

    const dry = await suspendCompany(base, { company: "cmp-sc-acme", reason: "abuse report", apply: false, force: false });
    assert.equal(dry.dryRun, true);
    assert.equal(dry.toStatus, "SUSPENDED");
    const still = await base.company.findUniqueOrThrow({ where: { id: acme } });
    assert.equal(still.status, "ACTIVE");
    assert.equal((await resolveActiveSessionToken(token)).status, "active", "dry run must not refuse members");
    assert.equal(await base.auditLog.count({ where: { action: "company_suspended" } }), 0);

    const applied = await suspendCompany(base, { company: acme, reason: "abuse report", apply: true, force: false });
    assert.equal(applied.dryRun, false);
    const after = await base.company.findUniqueOrThrow({ where: { id: acme } });
    assert.equal(after.status, "SUSPENDED");
    assert.equal(after.lockedReason, "MANUAL");
    assert.ok(after.lockedAt);
    const audits = await base.auditLog.findMany({ where: { companyId: acme, action: "company_suspended" } });
    assert.equal(audits.length, 1);
    assert.match(String(audits[0].description), /abuse report/);
    assert.equal(audits[0].actorName, "suspend-company script");
    assert.equal((await resolveActiveSessionToken(token)).status, "company_inactive", "members of a non-ACTIVE company are already refused");

    await assert.rejects(suspendCompany(base, { company: acme, reason: "again", apply: true, force: false }), /already SUSPENDED/);

    await assert.rejects(unsuspendCompany(base, { company: "", reason: "restore", apply: true, force: false }), /--company/);
    await assert.rejects(unsuspendCompany(base, { company: acme, reason: "  ", apply: true, force: false }), /--reason/);
    const unsuspendDry = await unsuspendCompany(base, { company: acme, reason: "reviewed, restore access", apply: false, force: false });
    assert.equal(unsuspendDry.dryRun, true);
    assert.equal(unsuspendDry.toStatus, "ACTIVE");
    assert.equal((await base.company.findUniqueOrThrow({ where: { id: acme } })).status, "SUSPENDED", "dry run must not unsuspend");
    assert.equal((await resolveActiveSessionToken(token)).status, "company_inactive", "dry run leaves sessions refused");
    const unsuspended = await unsuspendCompany(base, { company: acme, reason: "reviewed, restore access", apply: true, force: false });
    assert.equal(unsuspended.dryRun, false);
    const afterUnsuspend = await base.company.findUniqueOrThrow({ where: { id: acme } });
    assert.equal(afterUnsuspend.status, "ACTIVE");
    assert.equal(afterUnsuspend.lockedAt, null);
    assert.equal(afterUnsuspend.lockedReason, null);
    const unsuspendAudits = await base.auditLog.findMany({ where: { companyId: acme, action: "company_unsuspended" } });
    assert.equal(unsuspendAudits.length, 1);
    assert.match(String(unsuspendAudits[0].description), /reviewed, restore access/);
    assert.equal(unsuspendAudits[0].actorName, "unsuspend-company script");
    assert.equal((await resolveActiveSessionToken(token)).status, "active", "unsuspend keeps sessions and restores them");
    await assert.rejects(unsuspendCompany(base, { company: acme, reason: "again", apply: true, force: false }), /already ACTIVE|not SUSPENDED/);

    const geofields = await base.company.findUnique({ where: { id: "cmp_geofields" } });
    if (!geofields) {
      await base.$executeRawUnsafe(
        `INSERT INTO "Company" (id, name, code, status, "blobPrefix", "updatedAt") VALUES ('cmp_geofields', 'GeoFields', 'geofields', 'ACTIVE', 'c/cmp_geofields/', now())`
      );
    } else {
      assert.equal(geofields.status, "ACTIVE");
      assert.equal(geofields.code, "geofields");
    }
    await assert.rejects(suspendCompany(base, { company: "geofields", reason: "no", apply: true, force: false }), /--force/);
    await assert.rejects(suspendCompany(base, { company: "cmp_geofields", reason: "no", apply: true, force: false }), /--force/);
    assert.equal((await base.company.findUniqueOrThrow({ where: { id: "cmp_geofields" } })).status, "ACTIVE");
    const forcedDry = await suspendCompany(base, { company: "geofields", reason: "approved", apply: false, force: true });
    assert.equal(forcedDry.dryRun, true);
    assert.equal(forcedDry.forced, true);
    assert.equal((await base.company.findUniqueOrThrow({ where: { id: "cmp_geofields" } })).status, "ACTIVE", "even --force is a dry run until --apply");

    // Unsuspend locks the company row and only updates a still-SUSPENDED company (Sentinel 3a).
    const raced = await fx.company("cmp_sc_unsuspend_race", "Unsuspend Race Co");
    await base.company.update({ where: { id: raced }, data: { status: "SUSPENDED", lockedReason: "MANUAL", lockedAt: new Date() } });
    const locker = base.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Company" WHERE id = ${raced} FOR UPDATE`;
      await new Promise((resolve) => setTimeout(resolve, 200));
      await tx.company.update({ where: { id: raced }, data: { status: "DELETED" } });
    });
    const unsuspender = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return unsuspendCompany(base, { company: raced, reason: "should not win", apply: true, force: false });
    })();
    const racedResults = await Promise.allSettled([locker, unsuspender]);
    assert.equal(racedResults[0].status, "fulfilled", "the concurrent status change must complete");
    assert.equal(racedResults[1].status, "rejected", "unsuspend must not change a company that is no longer SUSPENDED");
    assert.equal((await base.company.findUniqueOrThrow({ where: { id: raced } })).status, "DELETED");
    assert.equal(await base.auditLog.count({ where: { companyId: raced, action: "company_unsuspended" } }), 0);

    const old = await fx.company("cmp_sc_old", "Old Co");
    await base.$executeRawUnsafe(`UPDATE "Company" SET "createdAt" = now() - interval '2 days' WHERE id = $1`, old);
    const today = await listCompaniesCreatedSince(base, new Date(Date.now() - 24 * 60 * 60 * 1000));
    const ids = today.map((r) => r.id).sort();
    assert.ok(ids.includes(acme) && ids.includes("cmp_geofields"));
    assert.ok(!ids.includes(old), "companies older than the window are omitted");

    const before = await fingerprint(base);
    const again = await listCompaniesCreatedSince(base, new Date(Date.now() - 24 * 60 * 60 * 1000));
    assert.equal(again.length, today.length);
    const cli = spawnSync(process.execPath, ["--import", "tsx", "scripts/companies-created-per-day.ts", "--days", "1"], {
      cwd: process.cwd(),
      env: process.env,
      encoding: "utf8"
    });
    assert.equal(cli.status, 0, cli.stderr || cli.stdout);
    assert.match(cli.stdout, /cmp_geofields|geofields/);
    const afterQ = await fingerprint(base);
    assert.deepEqual(afterQ, before, "the query script and helper must not write");
  } finally {
    await base.$disconnect();
  }
  console.log("suspend-company + unsuspend-company + companies-created-per-day passed: dry-run default, apply writes audit+SUSPENDED, unsuspend restores ACTIVE and sessions, GeoFields needs --force, query is read-only");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
