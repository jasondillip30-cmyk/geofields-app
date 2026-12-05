// Wave 2 billing M2 (dec4 spec §2): import project RATE LINES and CONTRACT TERMS into ONE company from an Admin-reviewed sheet.
// Insert-only: new ProjectBillingRateItem lines, and contract terms only on a project whose terms are still empty; a stored line or term that differs is listed for review, never overwritten.
// Existing projects only: no project, client, invoice, subscription, payment or revenue is created. Dry run by default; --execute needs an Admin --actor and the dry run's --sign-off code.
// Local and Preview-style databases only (assertSeedTarget: production and unidentified remote hosts are refused before any connection).
// Output never contains customer text or amounts: row ids and counts only. Usage: USAGE in scripts/lib/rates-import/cli.ts and docs/billing-rates-import.md.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

import { runAsCompany } from "../src/lib/db/company-context";
import { createScopedPrisma } from "../src/lib/db/scoped-prisma";
import { scrubHosts } from "../src/lib/prod-db-guard";
import { assertOffRepo, assertSeedTarget, fileId, writeNewPrivateFile } from "./lib/seed-master/cli";
import { readXlsxBuffer, XLSX_LIMITS, XlsxError } from "./lib/seed-master/xlsx-reader";
import { ActorRefusedError, applyRateSheet, dryRunRateSheet, loadRatesExisting, RatePlanBlockedError, resolveAdminActor, SignOffMismatchError } from "./lib/rates-import/apply";
import { parseRateArgs } from "./lib/rates-import/cli";
import { extractRatesWorkbook, MAX_RATE_ROWS, type RateCandidate } from "./lib/rates-import/extract";
import { ratePlanSummary, ratesSignOff, type RatePlan } from "./lib/rates-import/plan";
import { buildRateRows, MAX_RATE_REVIEW_BYTES, parseRateCsv, RateReviewError, renderRateCsv, renderRateHtml } from "./lib/rates-import/review-sheet";

let base: PrismaClient | null = null;

function printPlan(plan: RatePlan) {
  console.info(JSON.stringify({ summary: ratePlanSummary(plan) }, null, 2));
  // Row ids only (values can be customer text or money; the review sheet is the place for them).
  for (const d of plan.differs.slice(0, 200)) console.info(`REVIEW ${d.row}: ${d.what === "inactive" ? "every stored line for this item code is INACTIVE (removed or archived in project setup): restore the code there first, then re-run (no row for it is added or reactivated)" : `a stored ${d.what === "rate" ? "rate line" : "contract"} differs from the sheet`}; not written (replacing stored terms is a separate audited step)`);
  for (const u of plan.unitReview.slice(0, 200)) console.info(`REVIEW ${u.row}: the unit is not the built-in unit for this item code; not written`);
  for (const u of plan.heldFx.slice(0, 200)) console.info(`REVIEW ${u.row}: not in USD and no booked FX rate for the date; not written (re-run once the rate is booked)`);
  for (const e of plan.errors.slice(0, 200)) console.info(`ERROR ${e.row}: ${e.message}`);
  if (plan.errors.length > 200) console.info(`... and ${plan.errors.length - 200} more error(s)`);
}

function readRateSheetFile(file: string): { text: string; sha256: string } {
  const real = assertOffRepo(file, "The review sheet");
  const st = fs.statSync(real);
  if (!st.isFile()) throw new Error("The review sheet is not a file.");
  if (st.size > MAX_RATE_REVIEW_BYTES) throw new Error(`The review sheet is larger than ${MAX_RATE_REVIEW_BYTES / 1024} KB.`);
  const buf = fs.readFileSync(real);
  return { text: buf.toString("utf8"), sha256: crypto.createHash("sha256").update(buf).digest("hex") };
}

async function main() {
  const args = parseRateArgs(process.argv.slice(2));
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
    const candidates: RateCandidate[] = [];
    const titles = new Map<string, Array<{ kind: string; value: string }>>();
    let sheetsRead = 0, skipped = 0, formulaCells = 0;
    for (const buf of inputs) {
      const wb = readXlsxBuffer(buf);
      const r = extractRatesWorkbook(fileId(buf), wb);
      candidates.push(...r.candidates);
      for (const [k, v] of r.titles) titles.set(k, v);
      sheetsRead += r.sheetsRead;
      skipped += r.sheetsSkipped;
      formulaCells += wb.formulaCells;
      if (candidates.length > MAX_RATE_ROWS) throw new Error(`More than ${MAX_RATE_ROWS} rate rows: extract fewer files at a time.`);
    }
    const existing = await runAsCompany(company.id, () => loadRatesExisting(db));
    const rows = buildRateRows(candidates, titles, existing.projects);
    fs.mkdirSync(out, { recursive: true, mode: 0o700 });
    writeNewPrivateFile(path.join(out, "rates-review-sheet.csv"), renderRateCsv(company.code, rows));
    writeNewPrivateFile(path.join(out, "rates-review-sheet.html"), renderRateHtml(company.code, rows, new Date().toISOString()));
    const by = (a: string) => rows.filter((r) => r.action === a).length;
    console.info(JSON.stringify({ ok: true, files: inputs.length, sheetsRead, sheetsSkipped: skipped, formulaCellsUsedCachedValue: formulaCells, rows: rows.length, add: by("add"), review: by("review") }, null, 2));
    console.info("Nothing was written to the database. Edit the CSV (project, client, action), then run: import (dry run first).");
    return;
  }

  const { text, sha256 } = readRateSheetFile(args.sheet);
  const sheet = parseRateCsv(text);
  if (sheet.company !== company.code) throw new Error("Import refused: the sheet is for a different company than --company.");

  if (!args.execute) {
    const plan = await runAsCompany(company.id, () => dryRunRateSheet(db, sheet));
    printPlan(plan);
    if (plan.errors.length > 0) {
      console.info("DRY RUN: nothing was written. No sign-off code: fix the ERROR rows above and dry-run again.");
      process.exitCode = 2;
    } else {
      console.info(`DRY RUN: nothing was written. Sheet + plan sign-off code: ${ratesSignOff(sha256, plan)}`);
    }
    return;
  }

  const manifestPath = assertOffRepo(`${path.resolve(args.sheet)}.rates-manifest.json`, "The manifest");
  if (fs.existsSync(manifestPath)) throw new Error("Import refused: this sheet already has a manifest (it was imported). Re-running is safe but needs a fresh sheet copy, or remove the manifest yourself.");
  const result = await runAsCompany(company.id, async () => {
    const actor = await resolveAdminActor(db, args.actor!);
    return applyRateSheet(db, sheet, { companyId: company.id, actor, sheetSha256: sha256, signOff: args.signOff });
  });
  // No manifest when this run created nothing (an idempotent re-run): a no-op must not leave a file that blocks a later genuine import of a fresh copy.
  if (result.createdRates.length === 0 && result.contractsSet.length === 0) {
    printPlan(result.plan);
    console.info(JSON.stringify({ ok: true, created: 0, batchId: result.batchId, manifest: null }, null, 2));
    return;
  }
  const manifest = { version: 1, createdAt: new Date().toISOString(), companyId: company.id, sheetSha256: sha256, batchId: result.batchId, createdRates: result.createdRates, contractsSet: result.contractsSet, summary: result.summary };
  writeNewPrivateFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n");
  printPlan(result.plan);
  console.info(JSON.stringify({ ok: true, createdRates: result.createdRates.length, contractsSet: result.contractsSet.length, batchId: result.batchId, manifest: manifestPath }, null, 2));
}

main()
  .catch((error) => {
    if (error instanceof RatePlanBlockedError) {
      printPlan(error.plan);
      console.error(error.message);
    } else if (error instanceof RateReviewError) {
      console.error(error.message);
      for (const p of error.problems) console.error(`  ${p}`);
    } else if (error instanceof XlsxError || error instanceof ActorRefusedError || error instanceof SignOffMismatchError) {
      console.error(`${error.name}: ${error.message}`);
    } else {
      console.error(scrubHosts(error instanceof Error ? error.message : String(error)));
    }
    process.exitCode = process.exitCode || 1;
  })
  .finally(async () => {
    await base?.$disconnect();
  });
