// Moves legacy "[usageReasonType:...]" / "[breakdown:...]" tags out of InventoryUsageRequest.reason into the
// breakdownReportId link. Runs per company through the company-scoped client (Sentinel P2 F3): every read and
// write is filtered to that company, and a tag that names another company's breakdown report (or one that no
// longer exists) is dropped instead of linked. Default: every company; `--company=<code>` limits it to one.
import { PrismaClient } from "@prisma/client";
import { parseLegacyInventoryUsageReason } from "../src/lib/legacy-inventory-usage-context";
import { runAsCompany } from "../src/lib/db/company-context";
import { createScopedPrisma, type ScopedPrismaClient } from "../src/lib/db/scoped-prisma";
import { normalizeCompanyCode } from "../src/lib/company-code";
import { assertCliNotOnProdDatabase, scrubHosts } from "../src/lib/prod-db-guard";

// Rewrites usage-request rows, so it never runs against production: a host on GEOFIELDS_PROD_DB_HOSTS is
// refused, a remote host is refused when that list is missing (fail closed), and so is VERCEL_ENV=production.
// The check runs before any connection. Running it on production needs its own reviewed change.
function assertNotProductionTarget() {
  if (process.env.VERCEL_ENV === "production" || process.env.NODE_ENV === "production") {
    throw new Error("Backfill refused: production environment.");
  }
  assertCliNotOnProdDatabase();
}

function companyArg(argv: string[]): string | null {
  const arg = argv.find((a) => a.startsWith("--company="));
  if (!arg) return null;
  const code = normalizeCompanyCode(arg.slice("--company=".length));
  if (!code) throw new Error("Backfill refused: --company=<code> is not a valid company code.");
  return code;
}

async function backfillCompany(db: ScopedPrismaClient) {
  const legacyRows = await db.inventoryUsageRequest.findMany({
    where: { OR: [{ reason: { contains: "[usageReasonType:" } }, { reason: { contains: "[breakdown:" } }] },
    select: { id: true, reason: true, maintenanceRequestId: true, breakdownReportId: true }
  });
  let updated = 0;
  let droppedBreakdownTags = 0;
  for (const row of legacyRows) {
    const parsed = parseLegacyInventoryUsageReason(row.reason);
    const cleanedReason = parsed.reasonDetails || row.reason;
    let taggedBreakdownId = parsed.breakdownReportId || null;
    if (taggedBreakdownId && !row.maintenanceRequestId && !row.breakdownReportId) {
      // Only link a breakdown report of this company (the scoped lookup cannot see other companies' rows).
      const own = await db.breakdownReport.findUnique({ where: { id: taggedBreakdownId }, select: { id: true } });
      if (!own) { taggedBreakdownId = null; droppedBreakdownTags += 1; }
    }
    const nextBreakdownId = row.maintenanceRequestId ? null : row.breakdownReportId || taggedBreakdownId;
    await db.inventoryUsageRequest.update({ where: { id: row.id }, data: { reason: cleanedReason, breakdownReportId: nextBreakdownId } });
    updated += 1;
  }
  return { scanned: legacyRows.length, updated, droppedBreakdownTags };
}

let base: PrismaClient | null = null;

async function main() {
  assertNotProductionTarget();
  const code = companyArg(process.argv.slice(2));
  base = new PrismaClient();
  const db = createScopedPrisma(base);
  // Company is the platform table (not tenant data): listing it needs the base client.
  const companies = await base.company.findMany({ where: code ? { code } : {}, select: { id: true, code: true }, orderBy: { id: "asc" } });
  if (code && companies.length === 0) throw new Error("Backfill refused: no company with that code.");
  const results: Record<string, Awaited<ReturnType<typeof backfillCompany>>> = {};
  for (const company of companies) {
    results[company.code] = await runAsCompany(company.id, () => backfillCompany(db));
  }
  console.info(JSON.stringify({ ok: true, companies: results }, null, 2));
}

main()
  .catch((error) => {
    console.error(scrubHosts(error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  })
  .finally(async () => {
    await base?.$disconnect();
  });
