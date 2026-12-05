// Operator helper: set a suspended company back to ACTIVE and clear the lock, with an audit row.
// The CLI is dry-run until --apply. GeoFields (cmp_geofields / geofields) is refused unless --force
// (break-glass; still needs Jason's approval on prod). Sessions are not revoked or version-bumped, so
// any session issued before the suspension works again after unsuspend.
import type { PrismaClient } from "@prisma/client";

import { isGeoFieldsCompany, type SuspendArgs } from "./suspend-company";

export type UnsuspendResult = {
  dryRun: boolean;
  companyId: string;
  code: string;
  name: string;
  fromStatus: string;
  toStatus: "ACTIVE";
  reason: string;
  forced: boolean;
};

export async function unsuspendCompany(db: PrismaClient, args: SuspendArgs): Promise<UnsuspendResult> {
  const companyKey = args.company?.trim() ?? "";
  const reason = args.reason?.trim() ?? "";
  if (!companyKey) throw new Error("Pass --company <id or code> (or --id / --code) and --reason <text>.");
  if (!reason) throw new Error("Pass --reason <text> (required; recorded on the audit row).");

  const company = await db.company.findFirst({
    where: { OR: [{ id: companyKey }, { code: companyKey.toLowerCase() }] }
  });
  if (!company) throw new Error("No company matches that id or code.");
  if (company.status !== "SUSPENDED") {
    throw new Error(`Company is already ${company.status}; not changing it (only SUSPENDED companies can be unsuspended).`);
  }
  const geo = isGeoFieldsCompany(company);
  if (geo && !args.force) {
    throw new Error("Refusing to unsuspend GeoFields (company #1). Pass --force if Jason has approved this. --force is break-glass only.");
  }

  const result: UnsuspendResult = {
    dryRun: !args.apply,
    companyId: company.id,
    code: company.code,
    name: company.name,
    fromStatus: company.status,
    toStatus: "ACTIVE",
    reason,
    forced: Boolean(geo && args.force)
  };
  if (!args.apply) return result;

  await db.$transaction(async (tx) => {
    await tx.company.update({
      where: { id: company.id },
      data: { status: "ACTIVE", lockedAt: null, lockedReason: null }
    });
    await tx.auditLog.create({
      data: {
        companyId: company.id,
        module: "company",
        entityType: "company",
        entityId: company.id,
        action: "company_unsuspended",
        description: `Unsuspended by operator script. Reason: ${reason}${result.forced ? " (--force, GeoFields)" : ""}`,
        beforeValueJson: JSON.stringify({
          status: company.status,
          lockedAt: company.lockedAt,
          lockedReason: company.lockedReason
        }),
        afterValueJson: JSON.stringify({ status: "ACTIVE", lockedAt: null, lockedReason: null }),
        actorName: "unsuspend-company script"
      }
    });
  });
  return result;
}
