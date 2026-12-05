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
    if (result.dryRun) {
      const forceNote = result.forced ? " [--force GeoFields]" : "";
      console.log(
        `DRY RUN (pass --apply to write). Would set ${result.code} (${result.companyId}) ${result.fromStatus} -> ACTIVE and clear the lock. Reason: ${result.reason}${forceNote}`
      );
    } else {
      console.log(
        `Set ${result.code} (${result.companyId}) to ACTIVE and cleared the lock. Existing sessions were kept, so members can sign in with them again.`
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
