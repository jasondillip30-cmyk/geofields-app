// CLI: print companies created in the last N days (default 1). findMany / SELECT only; no writes.
// Running this against production needs Jason's approval. Calls assertLocalDb first.
import { PrismaClient } from "@prisma/client";

import { assertLocalDb } from "./lib/assert-local-db";
import { createdSince, escapeCliText, listCompaniesCreatedSince, parseCreatedPerDayArgs } from "./lib/companies-created-per-day";

async function main() {
  assertLocalDb();
  const { days } = parseCreatedPerDayArgs(process.argv.slice(2));
  const db = new PrismaClient();
  try {
    const rows = await listCompaniesCreatedSince(db, createdSince(days));
    console.log(`companies with createdAt in the last ${days} day(s): ${rows.length}`);
    for (const row of rows) {
      console.log([row.createdAt.toISOString(), row.id, row.code, row.status, escapeCliText(row.name)].join("\t"));
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "companies-created-per-day failed");
  process.exit(1);
});
