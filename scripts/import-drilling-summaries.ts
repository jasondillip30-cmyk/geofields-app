// Wave 2 item 3: import HISTORICAL drilling summaries (DD_Charges-style sheets) into ONE company from an Admin-reviewed sheet.
// Insert-only into DrillingSummary; billable amount priced once from the rate card in force (dec4 §2; internal, counts by basis only on stdout); no invoices, revenue, rigs or projects are created or changed; dry run by default.
// Local and Preview-style databases only (assertSeedTarget: production and unidentified remote hosts are refused before any connection).
// Output never contains customer text: row ids, counts and messages only. Usage: USAGE below and docs/drilling-summaries-import.md.
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

import { runAsCompany } from "../src/lib/db/company-context";
import { createScopedPrisma } from "../src/lib/db/scoped-prisma";
import { scrubHosts } from "../src/lib/prod-db-guard";
import { correctionLine, DiffFileConflictError, renderDiffCsv, replaceSignOff, writeDiffFileOnce } from "./lib/replace/audited-replace";
import { assertOffRepo, assertSeedTarget, fileId, writeNewPrivateFile } from "./lib/seed-master/cli";
import { readXlsxBuffer, XLSX_LIMITS, XlsxError } from "./lib/seed-master/xlsx-reader";
import { ActorRefusedError, applyDrillSheet, DrillPlanBlockedError, dryRunDrillSheet, loadDrillExisting, resolveAdminActor } from "./lib/drilling-import/apply";
import { extractDrillingWorkbook, MAX_DRILL_ROWS, type DrillCandidate } from "./lib/drilling-import/extract";
import { drillPlanSummary, type DrillPlan } from "./lib/drilling-import/plan";
import { buildDrillRows, DrillReviewError, MAX_DRILL_REVIEW_BYTES, parseDrillCsv, renderDrillCsv, renderDrillHtml } from "./lib/drilling-import/review-sheet";
import crypto from "node:crypto";
import { parseDrillArgs } from "./lib/drilling-import/cli";

let base: PrismaClient | null = null;

const notInFileCount = (plan: DrillPlan) => plan.notInFile;

function printPlan(plan: DrillPlan) {
  // Corrections: row id, table and field names only (values can be customer text; they go to the private diff file).
  for (const c of plan.corrections) console.info(correctionLine(c));
  console.info(JSON.stringify({ summary: drillPlanSummary(plan) }, null, 2));
  // Billing feed: a rate line whose unit does not match the measure adds 0; list it for review (row id and item code only, no amounts).
  for (const u of (plan.billing?.unitMismatch ?? []).slice(0, 200)) console.info(`REVIEW ${u.row}: rate ${u.itemCode} has a different unit; billed 0 for that line`);
  for (const u of (plan.billing?.heldFx ?? []).slice(0, 200)) console.info(`REVIEW ${u.row}: rate ${u.itemCode} is not in USD and has no booked FX rate; summary left unpriced`);
  for (const u of (plan.billing?.missingSource ?? []).slice(0, 200)) console.info(`REVIEW ${u.row}: rate ${u.itemCode} is in force but the import has no source field for it; billed 0 for that line`);
  for (const u of (plan.billing?.notWhole ?? []).slice(0, 200)) console.info(`REVIEW ${u.row}: pack-move value is not a whole number of moves; the project bills ${u.itemCode} per move; billed 0 for that line`);
  for (const u of (plan.billing?.missingRate ?? []).slice(0, 200)) console.info(`REVIEW ${u.row}: the summary has hours for ${u.itemCode} but no ${u.itemCode} rate is in force on its date; billed 0 for that line (add the rate, then re-import)`);
  for (const e of plan.errors.slice(0, 200)) console.info(`ERROR ${e.row}: ${e.message}`);
  if (plan.errors.length > 200) console.info(`... and ${plan.errors.length - 200} more error(s)`);
}

function readDrillSheetFile(file: string): { text: string; sha256: string } {
  const real = assertOffRepo(file, "The review sheet");
  const st = fs.statSync(real);
  if (!st.isFile()) throw new Error("The review sheet is not a file.");
  if (st.size > MAX_DRILL_REVIEW_BYTES) throw new Error(`The review sheet is larger than ${MAX_DRILL_REVIEW_BYTES / 1024} KB.`);
  const buf = fs.readFileSync(real);
  return { text: buf.toString("utf8"), sha256: crypto.createHash("sha256").update(buf).digest("hex") };
}

async function main() {
  const args = parseDrillArgs(process.argv.slice(2));
  assertSeedTarget();
  base = new PrismaClient();
  const db = createScopedPrisma(base);
  const company = await base.company.findUnique({ where: { code: args.company }, select: { id: true, code: true } });
  if (!company) throw new Error("Import refused: no company with that code.");

  if (args.command === "extract") {
    const out = assertOffRepo(args.out, "The output directory");
    const inputs = args.inputs.map((input) => {
      const real = assertOffRepo(input, "An input file");
      if (!/\.xlsx$/i.test(real)) throw new XlsxError("only .xlsx files are accepted");
      if (fs.statSync(real).size > XLSX_LIMITS.fileBytes) throw new XlsxError("an input file is over the size limit");
      return fs.readFileSync(real);
    });
    const candidates: DrillCandidate[] = [];
    const titles = new Map<string, Array<{ kind: string; value: string }>>();
    let sheetsRead = 0;
    let skipped = 0;
    let formulaCells = 0;
    for (const buf of inputs) {
      const wb = readXlsxBuffer(buf);
      const r = extractDrillingWorkbook(fileId(buf), wb);
      candidates.push(...r.candidates);
      for (const [k, v] of r.titles) titles.set(k, v);
      sheetsRead += r.sheetsRead;
      skipped += r.sheetsSkipped;
      formulaCells += wb.formulaCells;
      if (candidates.length > MAX_DRILL_ROWS) throw new Error(`More than ${MAX_DRILL_ROWS} drilling rows: extract fewer files at a time.`);
    }
    const existing = await runAsCompany(company.id, () => loadDrillExisting(db));
    const rows = buildDrillRows(candidates, titles, existing);
    fs.mkdirSync(out, { recursive: true, mode: 0o700 });
    writeNewPrivateFile(path.join(out, "drilling-review-sheet.csv"), renderDrillCsv(company.code, rows));
    writeNewPrivateFile(path.join(out, "drilling-review-sheet.html"), renderDrillHtml(company.code, rows, new Date().toISOString()));
    const by = (a: string) => rows.filter((r) => r.action === a).length;
    console.info(JSON.stringify({ ok: true, files: inputs.length, sheetsRead, sheetsSkipped: skipped, formulaCellsUsedCachedValue: formulaCells, rows: rows.length, add: by("add"), skip: by("skip"), review: by("review") }, null, 2));
    console.info("Nothing was written to the database. Edit the CSV (project, client, rig, action), then run: import (dry run first).");
    return;
  }

  const { text, sha256 } = readDrillSheetFile(args.sheet);
  const sheet = parseDrillCsv(text);
  if (sheet.company !== company.code) throw new Error("Import refused: the sheet is for a different company than --company.");

  if (!args.execute) {
    const plan = await runAsCompany(company.id, () => dryRunDrillSheet(db, sheet));
    printPlan(plan);
    // Scout F7: a sheet with problems gets no sign-off code, so there is nothing to carry into --execute until the sheet is fixed.
    if (plan.errors.length > 0) {
      console.info("DRY RUN: nothing was written. No sign-off code: fix the ERROR rows above and dry-run again.");
      process.exitCode = 2;
    } else {
      // Dec 4 §3: with corrections, the code signs the diff (sheet + every old -> new value), and the diff itself goes to a private file next to the sheet.
      const signOff = replaceSignOff(sha256, plan.corrections);
      if (plan.corrections.length > 0) {
        const diffPath = assertOffRepo(`${path.resolve(args.sheet)}.replace-diff-${signOff}.csv`, "The diff file");
        // Finding 10: never trust a file that is already there; it must be a regular 0600 file with exactly this diff, else refuse.
        writeDiffFileOnce(diffPath, renderDiffCsv(plan.corrections, plan.exists.length, notInFileCount(plan)));
        console.info(`Correction diff (old -> new per field): ${diffPath}`);
      }
      console.info(`DRY RUN: nothing was written. ${plan.corrections.length > 0 ? "Diff" : "Sheet"} sign-off code: ${signOff}`);
    }
    return;
  }

  const manifestPath = assertOffRepo(`${path.resolve(args.sheet)}.drilling-manifest.json`, "The manifest");
  if (fs.existsSync(manifestPath)) throw new Error("Import refused: this sheet already has a manifest (it was imported). Re-running is safe but needs a fresh sheet copy, or remove the manifest yourself.");
  const result = await runAsCompany(company.id, async () => {
    const actor = await resolveAdminActor(db, args.actor!);
    return applyDrillSheet(db, sheet, { companyId: company.id, actor, sheetSha256: sha256, signOff: args.signOff });
  });
  // Skip the manifest when this run created nothing (an idempotent re-run). A no-op must not leave a file that would
  // block a later genuine import of a fresh copy of the same sheet.
  if (result.created.length === 0 && result.replaced.length === 0) {
    printPlan(result.plan);
    console.info(JSON.stringify({ ok: true, created: 0, batchId: result.batchId, manifest: null }, null, 2));
    return;
  }
  const manifest = { version: 1, createdAt: new Date().toISOString(), companyId: company.id, sheetSha256: sha256, batchId: result.batchId, created: result.created, replaced: result.replaced, summary: result.summary };
  writeNewPrivateFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  printPlan(result.plan);
  console.info(JSON.stringify({ ok: true, created: result.created.length, replaced: result.replaced.length, batchId: result.batchId, manifest: manifestPath }, null, 2));
}

main()
  .catch((error) => {
    if (error instanceof DrillPlanBlockedError) {
      printPlan(error.plan);
      console.error(error.message);
    } else if (error instanceof DrillReviewError) {
      console.error(error.message);
      for (const p of error.problems) console.error(`  ${p}`);
    } else if (error instanceof XlsxError || error instanceof ActorRefusedError || error instanceof DiffFileConflictError) {
      console.error(`${error.name}: ${error.message}`);
    } else {
      console.error(scrubHosts(error instanceof Error ? error.message : String(error)));
    }
    process.exitCode = process.exitCode || 1;
  })
  .finally(async () => {
    await base?.$disconnect();
  });
