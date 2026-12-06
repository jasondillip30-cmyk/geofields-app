// Operator helper: set a suspended company back to ACTIVE and clear a manual lock, with an audit row.
// When ENABLE_COMPANY_PLANS is on, a NON_PAYMENT lock is restored only if payment has lapsed. An
// expired trial stays read-only from trialEndsAt and is not labelled as a payment lock. Sessions are not
// revoked or version-bumped, so any session issued before the suspension works again after unsuspend.
// The CLI is dry-run until --apply. Company #1 (`cmp_geofields` / geofields) is refused unless --force
// (break-glass; still needs Jason's approval on prod).
import type { PrismaClient } from "@prisma/client";

import { lockCompanyRow } from "../../src/lib/db/lock-company";
import { isCompanyPlansEnabled } from "../../src/lib/feature-flags";
import { planLockAfterUnsuspend, type CompanyPlanSnapshot } from "../../src/lib/plans/access";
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
  lockedReason: "NON_PAYMENT" | null;
};

async function priorLockedReason(db: PrismaClient, company: { id: string; lockedReason: string | null }): Promise<string | null> {
  if (company.lockedReason && company.lockedReason !== "MANUAL") return company.lockedReason;
  const last = await db.auditLog.findFirst({
    where: { companyId: company.id, action: "company_suspended" },
    orderBy: { createdAt: "desc" },
    select: { beforeValueJson: true }
  });
  if (!last?.beforeValueJson) return company.lockedReason;
  try {
    const before = JSON.parse(last.beforeValueJson) as { lockedReason?: string | null };
    return before.lockedReason ?? company.lockedReason;
  } catch {
    return company.lockedReason;
  }
}

function asSnapshot(company: {
  id: string;
  status: string;
  lockedAt: Date | null;
  lockedReason: string | null;
  planCode: string | null;
  planInterval: string | null;
  trialStartedAt: Date | null;
  trialEndsAt: Date | null;
  trialExtensionUsedAt: Date | null;
  pilotEndsAt: Date | null;
  paidAt: Date | null;
}): CompanyPlanSnapshot {
  return {
    id: company.id,
    status: company.status,
    lockedAt: company.lockedAt,
    lockedReason: company.lockedReason,
    planCode: company.planCode,
    planInterval: company.planInterval,
    trialStartedAt: company.trialStartedAt,
    trialEndsAt: company.trialEndsAt,
    trialExtensionUsedAt: company.trialExtensionUsedAt,
    pilotEndsAt: company.pilotEndsAt,
    paidAt: company.paidAt
  };
}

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

  const prior = await priorLockedReason(db, company);
  const now = new Date();
  const lock = planLockAfterUnsuspend(asSnapshot(company), now, isCompanyPlansEnabled(), prior);

  const result: UnsuspendResult = {
    dryRun: !args.apply,
    companyId: company.id,
    code: company.code,
    name: company.name,
    fromStatus: company.status,
    toStatus: "ACTIVE",
    reason,
    forced: Boolean(geo && args.force),
    lockedReason: lock.lockedReason
  };
  if (!args.apply) return result;

  await db.$transaction(async (tx) => {
    await lockCompanyRow(tx, company.id);
    const updated = await tx.company.updateMany({
      where: { id: company.id, status: "SUSPENDED" },
      data: { status: "ACTIVE", lockedAt: lock.lockedAt, lockedReason: lock.lockedReason }
    });
    if (updated.count !== 1) {
      throw new Error("Company is no longer SUSPENDED; not changing it.");
    }
    await tx.auditLog.create({
      data: {
        companyId: company.id,
        module: "company",
        entityType: "company",
        entityId: company.id,
        action: "company_unsuspended",
        description: `Unsuspended by operator script. Reason: ${reason}${result.forced ? " (--force, company #1)" : ""}`,
        beforeValueJson: JSON.stringify({
          status: company.status,
          lockedAt: company.lockedAt,
          lockedReason: company.lockedReason
        }),
        afterValueJson: JSON.stringify({
          status: "ACTIVE",
          lockedAt: lock.lockedAt ? lock.lockedAt.toISOString() : null,
          lockedReason: lock.lockedReason
        }),
        actorName: "unsuspend-company script"
      }
    });
  });
  return result;
}
