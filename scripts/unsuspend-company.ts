// CLI: unsuspend a company (ACTIVE, lock cleared, AuditLog). Dry-run unless --apply. Calls assertLocalDb first.
// Running this against production needs Jason's approval. --force (GeoFields only) is break-glass and still needs that approval.
import { PrismaClient } from "@prisma/client";

import { assertLocalDb } from "./lib/assert-local-db";
import { parseSuspendArgs } from "./lib/suspend-company";
import { unsuspendCompany } from "./lib/unsuspend-company";

async function main() {
  assertLocalDb();
  const args = parseSuspendArgs(process.argv.slice(2));
  const db = new PrismaClient();
  try {
    const result = await unsuspendCompany(db, args);
    const lockNote = result.lockedReason === "NON_PAYMENT"
      ? "and restored the non-payment read-only lock"
      : "and cleared the manual lock";
    if (result.dryRun) {
      const forceNote = result.forced ? " [--force company #1]" : "";
      console.log(
        `DRY RUN (pass --apply to write). Would set ${result.code} (${result.companyId}) ${result.fromStatus} -> ACTIVE ${lockNote}. Reason: ${result.reason}${forceNote}`
      );
    } else {
      console.log(
        `Set ${result.code} (${result.companyId}) to ACTIVE ${lockNote}. Existing sessions were kept, so members can sign in with them again.`
      );
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "unsuspend-company failed");
  process.exit(1);
});
