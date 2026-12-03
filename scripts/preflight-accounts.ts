// Read-only pre-flight for the accounts backfill (spec 5 step 6a). Prints counts and user ids, never emails.
// Exit 2 when something blocks the backfill. Refuses production targets before connecting.
import { PrismaClient } from "@prisma/client";

import { assertCliNotOnProdDatabase } from "../src/lib/prod-db-guard";
import { preflightAccounts } from "./lib/account-backfill";

async function main() {
  if (process.env.VERCEL_ENV === "production" || process.env.NODE_ENV === "production") throw new Error("Pre-flight refused: production environment.");
  assertCliNotOnProdDatabase();
  const db = new PrismaClient();
  try {
    const report = await preflightAccounts(db);
    console.log(JSON.stringify(report, null, 2));
    if (report.blocking) process.exitCode = 2;
  } finally {
    await db.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Pre-flight failed.");
  process.exit(1);
});
