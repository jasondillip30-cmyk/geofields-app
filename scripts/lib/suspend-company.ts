// Operator helper: set a company to SUSPENDED with an audit row. The CLI is dry-run until --apply.
// GeoFields (cmp_geofields / geofields) is refused unless --force (break-glass; still needs Jason's approval on prod).
// Members are then refused by the existing non-ACTIVE company check (company_inactive); this helper does not
// bump membership sessionVersion or revoke sessions, so that path is what a later unsuspend would also reverse.
import type { PrismaClient } from "@prisma/client";

export const GEOFIELDS_COMPANY_ID = "cmp_geofields";
export const GEOFIELDS_COMPANY_CODE = "geofields";

export type SuspendArgs = {
  company: string | null;
  reason: string | null;
  apply: boolean;
  force: boolean;
};

export type SuspendResult = {
  dryRun: boolean;
  companyId: string;
  code: string;
  name: string;
  fromStatus: string;
  toStatus: "SUSPENDED";
  reason: string;
  forced: boolean;
};

export function parseSuspendArgs(argv: string[]): SuspendArgs {
  let company: string | null = null;
  let reason: string | null = null;
  let apply = false;
  let force = false;
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--apply") apply = true;
    else if (a === "--force") force = true;
    else if (a === "--company" || a === "--id" || a === "--code") {
      company = argv[i + 1] ?? "";
      i += 1;
    } else if (a === "--reason") {
      reason = argv[i + 1] ?? "";
      i += 1;
    } else {
      throw new Error(`Unknown option: ${a}`);
    }
  }
  return { company, reason, apply, force };
}

export function isGeoFieldsCompany(company: { id: string; code: string }): boolean {
  return company.id === GEOFIELDS_COMPANY_ID || company.code.toLowerCase() === GEOFIELDS_COMPANY_CODE;
}

export async function suspendCompany(db: PrismaClient, args: SuspendArgs): Promise<SuspendResult> {
  const companyKey = args.company?.trim() ?? "";
  const reason = args.reason?.trim() ?? "";
  if (!companyKey) throw new Error("Pass --company <id or code> (or --id / --code) and --reason <text>.");
  if (!reason) throw new Error("Pass --reason <text> (required; recorded on the audit row).");

  const company = await db.company.findFirst({
    where: { OR: [{ id: companyKey }, { code: companyKey.toLowerCase() }] }
  });
  if (!company) throw new Error("No company matches that id or code.");
  if (company.status !== "ACTIVE") {
    throw new Error(`Company is already ${company.status}; not changing it.`);
  }
  const geo = isGeoFieldsCompany(company);
  if (geo && !args.force) {
    throw new Error("Refusing to suspend GeoFields (company #1). Pass --force if Jason has approved this. --force is break-glass only.");
  }

  const result: SuspendResult = {
    dryRun: !args.apply,
    companyId: company.id,
    code: company.code,
    name: company.name,
    fromStatus: company.status,
    toStatus: "SUSPENDED",
    reason,
    forced: Boolean(geo && args.force)
  };
  if (!args.apply) return result;

  const now = new Date();
  await db.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Company" WHERE id = ${company.id} FOR UPDATE`;
    const updated = await tx.company.updateMany({
      where: { id: company.id, status: "ACTIVE" },
      data: { status: "SUSPENDED", lockedAt: now, lockedReason: "MANUAL" }
    });
    if (updated.count !== 1) {
      throw new Error("Company is no longer ACTIVE; not changing it.");
    }
    await tx.auditLog.create({
      data: {
        companyId: company.id,
        module: "company",
        entityType: "company",
        entityId: company.id,
        action: "company_suspended",
        description: `Suspended by operator script. Reason: ${reason}${result.forced ? " (--force, GeoFields)" : ""}`,
        beforeValueJson: JSON.stringify({
          status: company.status,
          lockedAt: company.lockedAt,
          lockedReason: company.lockedReason
        }),
        afterValueJson: JSON.stringify({ status: "SUSPENDED", lockedAt: now.toISOString(), lockedReason: "MANUAL" }),
        actorName: "suspend-company script"
      }
    });
  });
  return result;
}
