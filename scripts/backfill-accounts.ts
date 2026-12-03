// Accounts backfill (spec 5 step 6a): one Account per distinct normalised email, User.accountId set. Stops on any pre-flight
// finding. Idempotent and batched.
//   node --import tsx scripts/backfill-accounts.ts --preflight [--allow-production]   read-only report, exit 2 on a blocking finding
//   node --import tsx scripts/backfill-accounts.ts [--allow-production]               the backfill
//   ... --verify-active-staff   OFF by default, NOT APPROVED BY JASON YET: also sets emailVerifiedAt for ACTIVE staff (one log line each)
// A production target needs the explicit --allow-production flag AND the host guard: the database host must be listed in
// GEOFIELDS_PROD_DB_HOSTS (an unlisted remote host is refused even with the flag). Running it on production is Jason-gated
// (see the Wave 1 report, runbook step M1). Details and the options: scripts/lib/backfill-cli.ts.
import { PrismaClient } from "@prisma/client";

import { assertBackfillTarget, parseBackfillArgs, runBackfillCli } from "./lib/backfill-cli";

async function main() {
  const argv = process.argv.slice(2);
  assertBackfillTarget(process.env, parseBackfillArgs(argv)); // before any connection is made
  const db = new PrismaClient();
  try {
    const { exitCode, output } = await runBackfillCli(db, argv, process.env);
    console.log(JSON.stringify(output, null, 2));
    process.exitCode = exitCode;
  } finally {
    await db.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "Backfill failed.");
  process.exit(1);
});
