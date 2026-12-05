// CLI: suspend a company (SUSPENDED + AuditLog). Dry-run unless --apply. Calls assertLocalDb first.
// Running this against production needs Jason's approval. --force (GeoFields only) is break-glass and still needs that approval.
import { PrismaClient } from "@prisma/client";

import { assertLocalDb } from "./lib/assert-local-db";
import { parseSuspendArgs, suspendCompany } from "./lib/suspend-company";

async function main() {
  assertLocalDb();
  const args = parseSuspendArgs(process.argv.slice(2));
  const db = new PrismaClient();
  try {
    const result = await suspendCompany(db, args);
    if (result.dryRun) {
      const forceNote = result.forced ? " [--force GeoFields]" : "";
      console.log(
        `DRY RUN (pass --apply to write). Would set ${result.code} (${result.companyId}) ${result.fromStatus} -> SUSPENDED. Reason: ${result.reason}${forceNote}`
      );
    } else {
      console.log(
        `Set ${result.code} (${result.companyId}) to SUSPENDED. Members of a non-ACTIVE company are already refused (company_inactive).`
      );
    }
  } finally {
    await db.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "suspend-company failed");
  process.exit(1);
});
