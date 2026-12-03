import { PrismaClient } from "@prisma/client";
import { parseLegacyInventoryUsageReason } from "../src/lib/legacy-inventory-usage-context";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";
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

let prisma: PrismaClient | null = null;

async function main() {
  assertNotProductionTarget();
  const db = (prisma = new PrismaClient());
  const legacyRows = await db.inventoryUsageRequest.findMany({
    where: {
      OR: [
        { reason: { contains: "[usageReasonType:" } },
        { reason: { contains: "[breakdown:" } }
      ]
    },
    select: {
      id: true,
      reason: true,
      maintenanceRequestId: true,
      breakdownReportId: true
    }
  });

  let updated = 0;
  for (const row of legacyRows) {
    const parsed = parseLegacyInventoryUsageReason(row.reason);
    const cleanedReason = parsed.reasonDetails || row.reason;
    const nextBreakdownId =
      row.maintenanceRequestId
        ? null
        : row.breakdownReportId || parsed.breakdownReportId || null;
    await db.inventoryUsageRequest.update({
      where: { id: row.id },
      data: {
        reason: cleanedReason,
        breakdownReportId: nextBreakdownId
      }
    });
    updated += 1;
  }

  console.info(
    JSON.stringify(
      {
        ok: true,
        scanned: legacyRows.length,
        updated
      },
      null,
      2
    )
  );
}

runAsCompany(SINGLE_COMPANY_ID, main)
  .catch((error) => {
    console.error(scrubHosts(error instanceof Error ? error.message : String(error)));
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma?.$disconnect();
  });
