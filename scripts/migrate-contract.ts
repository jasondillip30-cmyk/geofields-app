// Post-deploy contract step: 100300 (validate composite FKs), 100500 (drop the companyId default), then the Wave 2 rate-history step (drop the old rate-line unique).
//   node --import tsx scripts/migrate-contract.ts                       read-only gate check (the default; writes nothing)
//   node --import tsx scripts/migrate-contract.ts --apply               apply what is pending (local disposable DB)
//   node --import tsx scripts/migrate-contract.ts --apply --allow-production --confirm-new-app-live-and-smoked   (production, Jason-gated)
//   node --import tsx scripts/migrate-contract.ts --assert-excluded     pre-deploy check: neither migration is in prisma/migrations
// ONLY after the new app is live and smoked: 100500 makes every insert without companyId fail (23502), which breaks the old live app.
// The migrations live in prisma/contract-migrations/, so the pre-deploy `prisma migrate deploy` can never apply them.
// Details and the launch order: docs/multi-company-migrations.md.
import { PrismaClient } from "@prisma/client";

import { scrubHosts } from "../src/lib/prod-db-guard";
import { assertContractTarget, parseContractArgs, runContract } from "./lib/contract-migrations";

async function main() {
  const argv = process.argv.slice(2);
  const flags = parseContractArgs(argv);
  if (flags.mode === "assert-excluded") {
    const { assertContractExcluded } = await import("./lib/contract-migrations");
    assertContractExcluded();
    console.log("ok: 100300 and 100500 are not in prisma/migrations");
    return;
  }
  assertContractTarget(process.env, flags); // before any connection is made
  const db = new PrismaClient();
  try {
    const { exitCode, output } = await runContract(db, argv, process.env);
    console.log(JSON.stringify(output, null, 2));
    process.exitCode = exitCode;
  } finally {
    await db.$disconnect();
  }
}

main().catch((error) => {
  const captured = typeof error?.stderr === "string" ? `\n${error.stderr}` : "";
  console.error(scrubHosts(`${error instanceof Error ? error.message : "Contract step failed."}${captured}`));
  process.exit(1);
});
