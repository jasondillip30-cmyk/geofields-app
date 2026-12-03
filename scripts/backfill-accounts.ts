// Accounts backfill (spec 5 step 6a): one Account per distinct normalised email, User.accountId set. Stops on
// any pre-flight finding. Idempotent and batched. Refuses production targets before connecting; running it on
// production needs Jason's approval and its own reviewed change.
import { PrismaClient } from "@prisma/client";

import { assertCliNotOnProdDatabase } from "../src/lib/prod-db-guard";
import { backfillAccounts } from "./lib/account-backfill";

async function main() {
  if (process.env.VERCEL_ENV === "production" || process.env.NODE_ENV === "production") throw new Error("Backfill refused: production environment.");
  assertCliNotOnProdDatabase();
  const db = new PrismaClient();
  try {
    console.log(JSON.stringify(await backfillAccounts(db)));
  } finally {
    await db.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Backfill failed.");
  process.exit(1);
});
