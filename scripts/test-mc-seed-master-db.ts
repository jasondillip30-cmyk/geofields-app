// Wave 2 item 1 (master-data seed) on a real Postgres with the contract step APPLIED (100500: no companyId default), SYNTHETIC data only:
// Admin-only actor, insert-only, company scoping, same-transaction audit, idempotent re-run, all-or-nothing rollback, rigs untouched, and the
// CLI end to end (extract, dry run, sign-off, execute, manifest) with no customer text in its output. Local disposable Postgres only.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

import { runAsCompany } from "../src/lib/db/company-context";
import { createScopedPrisma } from "../src/lib/db/scoped-prisma";
import { replaceSignOff, SignOffMismatchError } from "./lib/replace/audited-replace";
import { ActorRefusedError, applySheet, dryRunSheet, PlanBlockedError, resolveAdminActor } from "./lib/seed-master/apply";
import { parseReviewCsv, renderReviewCsv } from "./lib/seed-master/review-sheet";
import type { ParsedSheet, SheetRow } from "./lib/seed-master/types";
import { buildXlsx } from "./lib/seed-master/xlsx-fixture";
import { applyContractTree } from "./lib/contract-migrations";
import { assertMcTestDatabaseUrl, createScratchDb, migrateDeploy } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const B = "cmp_seed_b";
const row = (o: Partial<SheetRow>): SheetRow => ({ row: "c01", type: "client", suggestedName: "", finalName: "", action: "add", client: "", location: "", startDate: "", endDate: "", status: "new", sources: "", notes: "", ...o });
const sheet = (rows: SheetRow[], company = "geofields"): ParsedSheet => ({ company, rows });

async function main() {
  assertMcTestDatabaseUrl();
  const scratch = await createScratchDb("seedm");
  let base: PrismaClient | null = null;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "seed-master-"));
  try {
    migrateDeploy(scratch.url);
    applyContractTree(scratch.url);
    base = new PrismaClient({ datasourceUrl: scratch.url });
    const dflt = await base.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'companyId' AND column_default IS NOT NULL`);
    assert.equal(Number(dflt[0].n), 0, "the DB has no companyId default (100500), so every create must pass companyId");
    const db = createScopedPrisma(base);
    const fx = memberFixtures(base);
    const companyA = (await base.company.findUniqueOrThrow({ where: { id: COMPANY_A } })).code;
    await fx.company(B, "Seed B");
    const adminA = await fx.member(COMPANY_A, "seed-admin-a", "ADMIN");
    await fx.member(COMPANY_A, "seed-manager-a", "MANAGER");
    await fx.member(COMPANY_A, "seed-removed-a", "ADMIN", { status: "REMOVED" });
    await fx.member(COMPANY_A, "seed-inactive-a", "ADMIN", { isActive: false });
    const adminB = await fx.member(B, "seed-admin-b", "ADMIN");
    const asA = <T>(fn: () => Promise<T>) => runAsCompany(COMPANY_A, fn);

    // ---- Admin-only actor, company-scoped lookup ----
    const actor = await asA(() => resolveAdminActor(db, "SEED-ADMIN-A@example.invalid"));
    assert.deepEqual([actor.id, actor.role], [adminA.id, "ADMIN"], "found case-insensitively");
    for (const email of ["seed-manager-a@example.invalid", "seed-removed-a@example.invalid", "seed-inactive-a@example.invalid", "seed-admin-b@example.invalid", "nobody@example.invalid", " "]) {
      await assert.rejects(asA(() => resolveAdminActor(db, email)), ActorRefusedError, email);
    }
    await assert.rejects(resolveAdminActor(db, "seed-admin-a@example.invalid"), /company|scope/i, "no company context: fail closed");
    // F-FX1: --actor is an EXACT address. The old lookup used a case-insensitive Prisma match (ILIKE), so _ and % in the typed value acted as wildcards.
    for (const email of ["seed_admin_a@example.invalid", "seed-admin-a%@example.invalid", "%@example.invalid", "seed-admin-_@example.invalid", "_____-admin-a@example.invalid", "seed-admin-a@example.invali_"]) {
      await assert.rejects(asA(() => resolveAdminActor(db, email)), ActorRefusedError, `wildcard-looking actor ${email}`);
    }
    assert.equal((await asA(() => resolveAdminActor(db, "  Seed-Admin-A@Example.Invalid  "))).id, adminA.id, "case and surrounding spaces are still tolerated");

    // ---- fixtures: an existing client and project in A; a same-named client in B; a client only B has; one rig in A ----
    const existingClient = await asA(() => db.client.create({ data: { name: "Existing Test Co" } }));
    await asA(() => db.project.create({ data: { clientId: existingClient.id, name: "Old Pit", location: "Old", startDate: new Date("2025-01-01") } }));
    await runAsCompany(B, async () => { await db.client.create({ data: { name: "Alpha Test Co" } }); await db.client.create({ data: { name: "Beta Only Co" } }); });
    await asA(() => db.rig.create({ data: { rigCode: "SEED-RIG-1", model: "m", serialNumber: "s1" } }));
    const counts = async () => ({
      clientsA: await base!.client.count({ where: { companyId: COMPANY_A } }), projectsA: await base!.project.count({ where: { companyId: COMPANY_A } }),
      clientsB: await base!.client.count({ where: { companyId: B } }), projectsB: await base!.project.count({ where: { companyId: B } }),
      rigs: await base!.rig.count(), audits: await base!.auditLog.count()
    });
    const before = await counts();

    const rows: SheetRow[] = [
      row({ row: "c01", suggestedName: "Alpha Test Co" }),
      row({ row: "c02", suggestedName: "existing test co" }),
      row({ row: "c03", suggestedName: "Held Test Co", action: "hold" }),
      row({ row: "p01", type: "project", suggestedName: "Active Pit", client: "c01", location: "North", startDate: "2026-01-01" }),
      row({ row: "p02", type: "project", suggestedName: "Past Pit", client: "c01", location: "South", startDate: "2025-01-01", endDate: "2025-06-30" }),
      row({ row: "p03", type: "project", suggestedName: "Future Pit", client: "Existing Test Co", location: "East", startDate: "2027-03-01" }),
      row({ row: "p04", type: "project", suggestedName: "Old Pit", client: "c02", action: "add", location: "Old", startDate: "2025-01-01" }),
      row({ row: "r01", type: "rig", suggestedName: "Seed Rig", action: "add" })
    ];

    // ---- dry run writes nothing ----
    const dry = await asA(() => dryRunSheet(db, sheet(rows)));
    assert.deepEqual(dry.errors, []);
    assert.deepEqual([dry.clientsToAdd.length, dry.projectsToAdd.length, dry.exists.length, dry.held.length], [1, 3, 2, 2]);
    assert.deepEqual(await counts(), before, "dry run wrote nothing");

    // ---- cross-company: a context for another company refuses the write, and nothing is left behind ----
    await assert.rejects(asA(() => applySheet(db, sheet(rows), { companyId: B, actor, sheetSha256: "0".repeat(64) })));
    assert.deepEqual(await counts(), before, "a foreign companyId wrote nothing");
    // Company B's client is invisible from A: a project can't be attached to it by name.
    const foreign = await asA(() => dryRunSheet(db, sheet([row({ row: "p01", type: "project", suggestedName: "Steal", client: "Beta Only Co", location: "L", startDate: "2026-01-01" })])));
    assert.match(foreign.errors[0].message, /not found/);

    // ---- apply ----
    const NOW = new Date("2026-12-04T12:00:00Z");
    const res = await asA(() => applySheet(db, sheet(rows), { companyId: COMPANY_A, actor, sheetSha256: "a".repeat(64), now: NOW }));
    assert.deepEqual([res.created.clients.length, res.created.projects.length], [1, 3]);
    const after = await counts();
    assert.deepEqual([after.clientsA, after.projectsA], [before.clientsA + 1, before.projectsA + 3]);
    assert.deepEqual([after.clientsB, after.projectsB, after.rigs], [before.clientsB, before.projectsB, before.rigs], "company B and the rigs are untouched");
    const rowsIn = await base.project.findMany({ where: { name: { in: ["Active Pit", "Past Pit", "Future Pit"] } }, include: { client: true }, orderBy: { name: "asc" } });
    assert.deepEqual(rowsIn.map((p) => [p.name, p.companyId, p.client.name, p.client.companyId, p.status]), [
      ["Active Pit", COMPANY_A, "Alpha Test Co", COMPANY_A, "ACTIVE"],
      ["Future Pit", COMPANY_A, "Existing Test Co", COMPANY_A, "PLANNED"],
      ["Past Pit", COMPANY_A, "Alpha Test Co", COMPANY_A, "ACTIVE"]
    ], "status follows the API rule (stored from the start date only; an ended project is shown as completed through closedAt); clients are linked inside the company");
    assert.ok(rowsIn.find((p) => p.name === "Past Pit")!.closedAt, "an ended project is closed like the API does");
    assert.equal(await base.client.count({ where: { name: "Alpha Test Co" } }), 2, "the same name in another company is a separate row");
    assert.equal(await base.rig.count({ where: { companyId: COMPANY_A } }), 1, "no rig was created");

    // ---- audit: one entry per row plus one batch entry, by the Admin ----
    assert.equal(after.audits - before.audits, 1 + 3 + 1);
    const audits = await base.auditLog.findMany({ where: { description: { contains: "aaaaaaaaaaaa" } } });
    assert.equal(audits.length, 5);
    assert.ok(audits.every((a) => a.actorId === adminA.id && a.actorRole === "ADMIN"));
    assert.deepEqual(audits.map((a) => `${a.module}:${a.action}`).sort(), ["clients:create", "projects:create", "projects:create", "projects:create", "seed-master:import"]);

    // ---- idempotent re-run: nothing created, nothing written, no audit ----
    const again = await asA(() => applySheet(db, sheet(rows), { companyId: COMPANY_A, actor, sheetSha256: "a".repeat(64), now: NOW }));
    assert.deepEqual([again.created.clients.length, again.created.projects.length, again.summary.exists], [0, 0, 6]);
    assert.deepEqual(await counts(), after, "the re-run wrote nothing");

    // ---- row-level errors: nothing written ----
    await assert.rejects(asA(() => applySheet(db, sheet([row({ row: "c01", suggestedName: "Fresh Co" }), row({ row: "p01", type: "project", suggestedName: "Bad", client: "c01", location: "", startDate: "nope" })]), { companyId: COMPANY_A, actor, sheetSha256: "b".repeat(64) })), (e) => e instanceof PlanBlockedError && e.plan.errors.length === 2);
    assert.deepEqual(await counts(), after, "a sheet with errors writes nothing at all");

    // ---- all-or-nothing: a database failure on the last row rolls back every earlier row and audit entry ----
    await base.$executeRawUnsafe(`CREATE FUNCTION seed_boom() RETURNS trigger AS $$ BEGIN IF NEW.name = 'Boom Pit' THEN RAISE EXCEPTION 'boom'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await base.$executeRawUnsafe(`CREATE TRIGGER seed_boom BEFORE INSERT ON "Project" FOR EACH ROW EXECUTE FUNCTION seed_boom()`);
    const boom = [row({ row: "c01", suggestedName: "Rollback Co" }), row({ row: "p01", type: "project", suggestedName: "Fine Pit", client: "c01", location: "L", startDate: "2026-01-01" }), row({ row: "p02", type: "project", suggestedName: "Boom Pit", client: "c01", location: "L", startDate: "2026-01-01" })];
    await assert.rejects(asA(() => applySheet(db, sheet(boom), { companyId: COMPANY_A, actor, sheetSha256: "c".repeat(64) })), /boom/);
    assert.deepEqual(await counts(), after, "the client, the first project and every audit entry rolled back together");
    await base.$executeRawUnsafe(`DROP TRIGGER seed_boom ON "Project"`);
    await base.$executeRawUnsafe(`DROP FUNCTION seed_boom()`);

    // ---- the CLI end to end (child process, scratch DB, files outside the repo) ----
    const env: Record<string, string | undefined> = { ...process.env, DATABASE_URL: scratch.url, GEOFIELDS_MC_TEST: "1" };
    delete env.VERCEL_ENV;
    const cli = (args: string[], extra: Record<string, string> = {}) => spawnSync(process.execPath, ["--import", "tsx", "scripts/seed-master-data.ts", ...args], { env: { ...env, ...extra } as NodeJS.ProcessEnv, encoding: "utf8", cwd: process.cwd() });
    const xlsx = path.join(tmp, "synthetic.xlsx");
    fs.writeFileSync(xlsx, buildXlsx([{ name: "Job 7", rows: [["Company:", "Cli Test Co"], ["Area:", "Cli Basin"], [], ["PROJECT", "Cost"], ["Cli Pit", 1], ["Existing Test Co", 2]] }, { name: "Pivot", rows: [["Row Labels", "x"]] }]));
    const outDir = path.join(tmp, "out");
    const names = ["Cli Test Co", "Cli Pit", "Cli Basin", "Existing Test Co", "Alpha Test Co"];
    const noNames = (r: { stdout: string; stderr: string }, what: string) => { for (const n of names) assert.ok(!(r.stdout + r.stderr).includes(n), `${what}: output must not contain customer text`); };
    const refusedInRepo = cli(["extract", `--company=${companyA}`, `--input=${xlsx}`, `--out=${path.join(process.cwd(), "tmp-seed-out")}`]);
    assert.notEqual(refusedInRepo.status, 0); assert.match(refusedInRepo.stderr, /inside the repository/);
    assert.ok(!fs.existsSync(path.join(process.cwd(), "tmp-seed-out")));
    const prodRefused = cli(["extract", `--company=${companyA}`, `--input=${xlsx}`, `--out=${outDir}`], { VERCEL_ENV: "production" });
    assert.match(prodRefused.stderr, /production environment/);
    const remoteRefused = cli(["extract", `--company=${companyA}`, `--input=${xlsx}`, `--out=${outDir}`], { DATABASE_URL: "postgresql://u@db.remote.example.invalid/x" });
    assert.match(remoteRefused.stderr, /GEOFIELDS_PROD_DB_HOSTS is not set/); assert.ok(!remoteRefused.stderr.includes("db.remote.example.invalid"), "hosts are never printed");
    const otherListed = cli(["extract", `--company=${companyA}`, `--input=${xlsx}`, `--out=${outDir}`], { DATABASE_URL: "postgresql://u@ep-fake-qa-33333333.example.neon.tech/x", GEOFIELDS_PROD_DB_HOSTS: "ep-fake-alpha-00000000.example.neon.tech" });
    assert.notEqual(otherListed.status, 0); assert.match(otherListed.stderr, /not named in GEOFIELDS_SEED_ALLOWED_HOSTS/);
    assert.ok(!otherListed.stderr.includes("ep-fake-qa-33333333"), "F3: a remote host that is not on the production list is still refused, and never printed");
    const ext = cli(["extract", `--company=${companyA}`, `--input=${xlsx}`, `--out=${outDir}`]);
    assert.equal(ext.status, 0, ext.stderr); noNames(ext, "extract");
    const csvPath = path.join(outDir, "review-sheet.csv");
    assert.equal(fs.statSync(csvPath).mode & 0o777, 0o600);
    assert.ok(fs.existsSync(path.join(outDir, "review-sheet.html")));
    assert.notEqual(cli(["extract", `--company=${companyA}`, `--input=${xlsx}`, `--out=${outDir}`]).status, 0, "never overwrites an earlier sheet");
    assert.deepEqual(await counts(), after, "extract wrote nothing to the database");
    const parsed = parseReviewCsv(fs.readFileSync(csvPath, "utf8"));
    assert.ok(parsed.rows.length >= 4 && parsed.rows.every((r) => r.type !== "rig"));
    const edited = parsed.rows.map((r) => {
      if (r.suggestedName === "Cli Test Co") return { ...r, action: "add" };
      if (r.suggestedName === "Cli Pit") return { ...r, action: "add", client: "Cli Test Co", location: "Cli Basin", startDate: "2026-02-01" };
      if (r.status === "exists") return r; // the existing client stays skip
      return { ...r, action: "skip" };
    });
    const sheetPath = path.join(tmp, "edited.csv");
    fs.writeFileSync(sheetPath, renderReviewCsv(parsed.company, edited));
    const unedited = cli(["import", `--company=${companyA}`, `--sheet=${csvPath}`]);
    assert.equal(unedited.status, 2, "an unreviewed sheet is blocked"); assert.match(unedited.stdout, /still 'review'/); noNames(unedited, "unedited dry run");
    assert.ok(!/sign-off code: [0-9a-f]{12}/i.test(unedited.stdout + unedited.stderr), "F7: a sheet with errors prints no sign-off code");
    assert.match(unedited.stdout, /No sign-off code/);
    const dryRun = cli(["import", `--company=${companyA}`, `--sheet=${sheetPath}`]);
    assert.equal(dryRun.status, 0, dryRun.stdout + dryRun.stderr); noNames(dryRun, "dry run");
    assert.match(dryRun.stdout, /DRY RUN: nothing was written/);
    const code = /sign-off code: ([0-9a-f]{12})/.exec(dryRun.stdout)![1];
    assert.deepEqual(await counts(), after, "the dry run wrote nothing");
    const run = (extra: string[]) => cli(["import", `--company=${companyA}`, `--sheet=${sheetPath}`, "--execute", ...extra]);
    assert.match(run([`--actor=seed-admin-a@example.invalid`, `--sign-off=${"0".repeat(12)}`]).stderr, /sign-off does not match/);
    assert.match(run([`--actor=seed-manager-a@example.invalid`, `--sign-off=${code}`]).stderr, /not an active Admin/);
    assert.match(cli(["import", `--company=seed-b`, `--sheet=${sheetPath}`]).stderr, /no company with that code|different company/);
    assert.deepEqual(await counts(), after, "refused runs wrote nothing");
    const exec1 = run([`--actor=seed-admin-a@example.invalid`, `--sign-off=${code}`]);
    assert.equal(exec1.status, 0, exec1.stdout + exec1.stderr); noNames(exec1, "execute");
    assert.ok(!(exec1.stdout + exec1.stderr).includes("seed-admin-a"), "the actor's email is never printed");
    const final = await counts();
    assert.deepEqual([final.clientsA, final.projectsA], [after.clientsA + 1, after.projectsA + 1]);
    const manifestPath = `${sheetPath}.seed-manifest.json`;
    assert.equal(fs.statSync(manifestPath).mode & 0o777, 0o600);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    assert.deepEqual([manifest.created.clients.length, manifest.created.projects.length, manifest.companyId], [1, 1, COMPANY_A]);
    assert.ok(!JSON.stringify(manifest).includes("Cli"), "the manifest holds ids, not names");
    const exec2 = run([`--actor=seed-admin-a@example.invalid`, `--sign-off=${code}`]);
    assert.notEqual(exec2.status, 0); assert.match(exec2.stderr, /already has a manifest/);
    fs.rmSync(manifestPath);
    const exec3 = run([`--actor=seed-admin-a@example.invalid`, `--sign-off=${code}`]);
    assert.equal(exec3.status, 0, exec3.stderr);
    assert.deepEqual(await counts(), final, "even without the manifest, a re-run creates nothing");
    // ---- dec4 §3 audited replace: a matched client or project with a changed mapped field is corrected in place (same id) ----
    const oldPit = await base.project.findFirstOrThrow({ where: { companyId: COMPANY_A, name: "Old Pit" } });
    const fixRows = [
      row({ row: "c01", suggestedName: "existing test co", finalName: "EXISTING TEST CO" }), // explicit final_name, same normalised key
      row({ row: "p01", type: "project", suggestedName: "Old Pit", client: "c01", location: "Old Camp", startDate: "2025-01-01", endDate: "2025-12-31" }),
      row({ row: "p02", type: "project", suggestedName: "Active Pit", client: "Alpha Test Co" }) // blanks keep the stored values: unchanged
    ];
    const fdry = await asA(() => dryRunSheet(db, sheet(fixRows)));
    assert.deepEqual(fdry.errors, []);
    assert.deepEqual(fdry.corrections.map((c) => [c.row, c.table, c.id, c.changes]), [
      ["c01", "Client", existingClient.id, [{ field: "name", old: "Existing Test Co", new: "EXISTING TEST CO" }]],
      ["p01", "Project", oldPit.id, [{ field: "location", old: "Old", new: "Old Camp" }, { field: "end_date", old: null, new: "2025-12-31" }]]
    ]);
    assert.deepEqual([fdry.exists.map((e) => e.row), fdry.clientsToAdd.length, fdry.projectsToAdd.length], [["p02"], 0, 0]);
    assert.ok(fdry.notInFile.projects >= 2, "stored projects absent from the file are counted, never deleted");
    const fsha = "f0".repeat(32);
    const beforeFix = await counts();
    await assert.rejects(asA(() => applySheet(db, sheet(fixRows), { companyId: COMPANY_A, actor, sheetSha256: fsha, now: NOW })), SignOffMismatchError, "corrections need the diff sign-off");
    await assert.rejects(asA(() => applySheet(db, sheet(fixRows), { companyId: COMPANY_A, actor, sheetSha256: fsha, signOff: fsha.slice(0, 12), now: NOW })), /sign-off does not match/);
    assert.deepEqual(await counts(), beforeFix, "refused: nothing written");
    const fres = await asA(() => applySheet(db, sheet(fixRows), { companyId: COMPANY_A, actor, sheetSha256: fsha, signOff: replaceSignOff(fsha, fdry.corrections), now: NOW }));
    assert.deepEqual(fres.replaced.map((r) => [r.table, r.id]), [["Client", existingClient.id], ["Project", oldPit.id]]);
    const afterFix = await counts();
    assert.deepEqual({ ...afterFix, audits: 0 }, { ...beforeFix, audits: 0 }, "replaced in place: no row added or removed");
    assert.equal(afterFix.audits - beforeFix.audits, 3, "two replace entries and one batch entry");
    assert.equal((await base.client.findUniqueOrThrow({ where: { id: existingClient.id } })).name, "EXISTING TEST CO");
    const pitNow = await base.project.findUniqueOrThrow({ where: { id: oldPit.id } });
    assert.deepEqual([pitNow.location, pitNow.endDate?.toISOString().slice(0, 10), pitNow.startDate.toISOString().slice(0, 10), pitNow.clientId], ["Old Camp", "2025-12-31", "2025-01-01", existingClient.id]);
    assert.ok(pitNow.closedAt, "an end date in the past closes the project like the API does");
    const fa = await base.auditLog.findMany({ where: { module: "seed-master-replace" }, orderBy: { entityType: "asc" } });
    assert.deepEqual(fa.map((a) => [a.entityType, a.entityId, a.action, a.actorId, a.actorRole, a.companyId]), [["client", existingClient.id, "replace", adminA.id, "ADMIN", COMPANY_A], ["project", oldPit.id, "replace", adminA.id, "ADMIN", COMPANY_A]]);
    assert.deepEqual(fa.map((a) => JSON.parse(a.beforeValueJson!)), [{ name: "Existing Test Co" }, { location: "Old", end_date: null }], "old values kept in the audit log");
    assert.deepEqual(JSON.parse(fa[1].afterValueJson!).changes, [{ field: "location", old: "Old", new: "Old Camp" }, { field: "end_date", old: null, new: "2025-12-31" }]);
    const fagain = await asA(() => applySheet(db, sheet(fixRows), { companyId: COMPANY_A, actor, sheetSha256: fsha, now: NOW }));
    assert.deepEqual([fagain.replaced.length, fagain.summary.corrections], [0, 0], "re-run: unchanged, nothing written");
    assert.deepEqual(await counts(), afterFix);
    // all-or-nothing: a failing insert after the replace rolls the replace and its audit entry back
    await base.$executeRawUnsafe(`CREATE FUNCTION seed_boom2() RETURNS trigger AS $$ BEGIN IF NEW.name = 'Boom Pit' THEN RAISE EXCEPTION 'boom2'; END IF; RETURN NEW; END $$ LANGUAGE plpgsql`);
    await base.$executeRawUnsafe(`CREATE TRIGGER seed_boom2 BEFORE INSERT ON "Project" FOR EACH ROW EXECUTE FUNCTION seed_boom2()`);
    const boomFix = [fixRows[0], row({ row: "p01", type: "project", suggestedName: "Old Pit", client: "c01", location: "Older Camp" }), row({ row: "p02", type: "project", suggestedName: "Boom Pit", client: "c01", location: "L", startDate: "2026-01-01" })];
    const boomPlan = await asA(() => dryRunSheet(db, sheet(boomFix)));
    await assert.rejects(asA(() => applySheet(db, sheet(boomFix), { companyId: COMPANY_A, actor, sheetSha256: fsha, signOff: replaceSignOff(fsha, boomPlan.corrections), now: NOW })), /boom2/);
    assert.equal((await base.project.findUniqueOrThrow({ where: { id: oldPit.id } })).location, "Old Camp", "the replace rolled back");
    assert.deepEqual(await counts(), afterFix, "and its audit entry");
    await base.$executeRawUnsafe(`DROP TRIGGER seed_boom2 ON "Project"`);
    await base.$executeRawUnsafe(`DROP FUNCTION seed_boom2()`);

    // ---- F1: concurrent executes of the same sheet create the projects once (per-company advisory lock) ----
    {
      const raceClient = await asA(() => db.client.create({ data: { name: "Race Test Co" } }));
      const raceRows = [
        row({ row: "p01", type: "project", suggestedName: "Race Pit One", client: "Race Test Co", location: "L1", startDate: "2026-01-01" }),
        row({ row: "p02", type: "project", suggestedName: "Race Pit Two", client: "Race Test Co", location: "L2", startDate: "2026-01-01" })
      ];
      const beforeRace = await counts();
      const results = await Promise.all(Array.from({ length: 6 }, () => asA(() => applySheet(db, sheet(raceRows), { companyId: COMPANY_A, actor, sheetSha256: "d".repeat(64), now: NOW }))));
      assert.equal(await base.project.count({ where: { clientId: raceClient.id } }), 2, "exactly two projects exist after six concurrent executes");
      assert.deepEqual(results.map((r) => r.created.projects.length).sort(), [0, 0, 0, 0, 0, 2], "one run created them, the others saw them and created nothing");
      const afterRace = await counts();
      assert.equal(afterRace.projectsA - beforeRace.projectsA, 2);
      assert.equal(afterRace.audits - beforeRace.audits, 2 + 1, "one project audit each plus one batch entry, written once");
      // The lock is per company: company B imports at the same time as company A, independently.
      const [bRes, aAgain] = await Promise.all([
        runAsCompany(B, () => applySheet(db, sheet([row({ row: "c01", suggestedName: "Race B Co" })]), { companyId: B, actor: { id: adminB.id, name: "Seed B Admin", role: "ADMIN" }, sheetSha256: "e".repeat(64), now: NOW })),
        asA(() => applySheet(db, sheet(raceRows), { companyId: COMPANY_A, actor, sheetSha256: "d".repeat(64), now: NOW }))
      ]);
      assert.deepEqual([bRes.created.clients.length, aAgain.created.projects.length], [1, 0]);
      const locks = await base.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(*) AS n FROM pg_locks WHERE locktype = 'advisory' AND database = (SELECT oid FROM pg_database WHERE datname = current_database())`);
      assert.equal(Number(locks[0].n), 0, "no advisory lock is left behind");
    }
    console.log("seed-master db passed: Admin-only actor; insert plus audited replace (same id, old values in the audit log, diff sign-off, all-or-nothing); company scoped with companyId passed explicitly (no default); same-transaction audit; idempotent; all-or-nothing; rigs untouched; CLI dry run, sign-off, manifest and off-repo guards");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
    await base?.$disconnect();
    await scratch.drop();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
