// CLI: platform mark-paid / mark-unpaid. Dry-run until --apply. Calls assertLocalDb first.
// Running against production needs Jason's approval. Does not unsuspend a company.
import { PrismaClient } from "@prisma/client";

import { assertLocalDb } from "./lib/assert-local-db";
import { manualBillingProvider } from "../src/lib/plans/company-plans";
import { setBillingProvider } from "../src/lib/billing/provider";
import { loadCompanyPlan } from "../src/lib/plans/company-plans";
import { applyMarkPaid } from "../src/lib/plans/access";

setBillingProvider(manualBillingProvider);

function parse(argv: string[]) {
  let company: string | null = null;
  let apply = false;
  let unpaid = false;
  let plan: string | null = null;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--apply") apply = true;
    else if (a === "--unpaid") unpaid = true;
    else if (a === "--plan") {
      plan = argv[i + 1] ?? "";
      i += 1;
    } else if (a === "--company" || a === "--id" || a === "--code") {
      company = argv[i + 1] ?? "";
      i += 1;
    } else throw new Error(`Unknown option: ${a}`);
  }
  return { company, apply, unpaid, plan };
}

async function main() {
  assertLocalDb();
  const args = parse(process.argv.slice(2));
  const key = args.company?.trim() ?? "";
  if (!key) throw new Error("Pass --company <id or code>.");
  const db = new PrismaClient();
  try {
    const row = await db.company.findFirst({ where: { OR: [{ id: key }, { code: key.toLowerCase() }] }, select: { id: true, code: true, status: true } });
    if (!row) throw new Error("No company matches that id or code.");
    if (row.status === "SUSPENDED") throw new Error("Refusing: this company is suspended. Mark-paid will not unsuspend it.");
    // Dry-run uses the same refusals as a real run (missing --plan on an ex-pilot, "pilot", or an unknown code).
    if (!args.unpaid) applyMarkPaid(await loadCompanyPlan(row.id), new Date(), args.plan);
    if (!args.apply) {
      console.log(`DRY RUN (pass --apply to write). Would ${args.unpaid ? "mark unpaid" : "mark paid"} ${row.code} (${row.id})${!args.unpaid && args.plan ? ` as ${args.plan}` : ""}.`);
      return;
    }
    if (args.unpaid) await manualBillingProvider.onPaymentFailedOrLapsed(row.id);
    else await manualBillingProvider.onPaymentReceived(row.id, { planCode: args.plan });
    const after = await loadCompanyPlan(row.id);
    console.log(`${args.unpaid ? "Marked unpaid" : "Marked paid"} ${row.code} (${row.id}). paidAt=${after.paidAt?.toISOString() ?? "null"}`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : "mark-company-paid failed");
  process.exit(1);
});
