// DB load/save for plan/trial/pilot/invoice/mark-paid. Company writes go through unscoped with an explicit id
// (the scoped client treats Company as read-only).
import { recordAuditLog } from "@/lib/audit";
import type { BillingProvider } from "@/lib/billing/provider";
import { SINGLE_COMPANY_ID } from "@/lib/db/company-context";
import { unscopedPrisma } from "@/lib/db/unscoped";
import { prisma } from "@/lib/prisma";
import {
  applyMarkPaid,
  applyMarkUnpaid,
  companyAccess,
  defaultSingleCompanyPilot,
  extendTrial,
  startTrial,
  type CompanyPlanSnapshot
} from "@/lib/plans/access";
import { isPricedPlanCode, type PlanInterval, type PricedPlanCode } from "@/lib/plans/catalog";

const SELECT = {
  id: true,
  status: true,
  lockedAt: true,
  lockedReason: true,
  planCode: true,
  planInterval: true,
  trialStartedAt: true,
  trialEndsAt: true,
  trialExtensionUsedAt: true,
  pilotEndsAt: true,
  paidAt: true
} as const;

function asSnapshot(row: CompanyPlanSnapshot): CompanyPlanSnapshot {
  return { ...row };
}

export async function loadCompanyPlan(companyId: string, now = new Date()): Promise<CompanyPlanSnapshot> {
  const row = await unscopedPrisma.company.findUnique({ where: { id: companyId }, select: SELECT });
  if (!row) throw new Error("Company not found.");
  if (companyId === SINGLE_COMPANY_ID && !row.planCode) {
    const seeded = defaultSingleCompanyPilot(now);
    await unscopedPrisma.company.update({
      where: { id: companyId },
      data: { planCode: "pilot", pilotEndsAt: seeded.pilotEndsAt }
    });
    return { ...asSnapshot(row), planCode: "pilot", pilotEndsAt: seeded.pilotEndsAt };
  }
  return asSnapshot(row);
}

async function save(companyId: string, next: CompanyPlanSnapshot, audit: { action: string; description: string; actorName?: string; actorId?: string }) {
  if (next.status === "SUSPENDED") {
    // Only persist paidAt if we somehow got here; never change status off SUSPENDED in this helper.
  }
  await unscopedPrisma.$transaction(async (tx) => {
    const current = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { status: true } });
    const data = {
      planCode: next.planCode,
      planInterval: next.planInterval,
      trialStartedAt: next.trialStartedAt,
      trialEndsAt: next.trialEndsAt,
      trialExtensionUsedAt: next.trialExtensionUsedAt,
      pilotEndsAt: next.pilotEndsAt,
      paidAt: next.paidAt,
      lockedAt: next.lockedAt,
      lockedReason: next.lockedReason as "PENDING_PAYMENT" | "NON_PAYMENT" | "MANUAL" | null
    };
    if (current.status !== "SUSPENDED") {
      await tx.company.update({
        where: { id: companyId },
        data: { ...data, status: next.status as "ACTIVE" | "PENDING_PAYMENT" | "LOCKED_UNPAID" | "SUSPENDED" | "OFFBOARDING" | "DELETED" }
      });
    } else {
      await tx.company.update({ where: { id: companyId }, data });
    }
    await tx.auditLog.create({
      data: {
        companyId,
        module: "billing",
        entityType: "company",
        entityId: companyId,
        action: audit.action,
        description: audit.description,
        actorName: audit.actorName ?? "plans"
      }
    });
  });
}

export async function startCompanyTrial(companyId: string, planCode: string, interval: PlanInterval, actor: { id?: string; name?: string }, now = new Date()) {
  const row = await loadCompanyPlan(companyId, now);
  const rigs = await unscopedPrisma.rig.count({ where: { companyId } });
  const next = startTrial(row, planCode, interval, rigs, now);
  await save(companyId, next, { action: "trial_started", description: `Started a ${planCode} ${interval} trial.`, actorId: actor.id, actorName: actor.name });
  return next;
}

export async function extendCompanyTrial(companyId: string, actor: { id?: string; name?: string }, now = new Date()) {
  const row = await loadCompanyPlan(companyId, now);
  const next = extendTrial(row, now);
  await save(companyId, next, { action: "trial_extended", description: "Granted the one 30-day trial extension.", actorId: actor.id, actorName: actor.name });
  return next;
}

export async function requestInvoice(companyId: string, planCode: string, interval: PlanInterval, actor: { accountId?: string; name?: string }) {
  if (!isPricedPlanCode(planCode)) throw new Error("Choose a priced plan to request an invoice.");
  const created = await prisma.invoiceRequest.create({
    data: { planCode, planInterval: interval, status: "open", requestedByName: actor.name ?? null, requestedByAccountId: actor.accountId ?? null }
  });
  await recordAuditLog({
    module: "billing",
    entityType: "invoice_request",
    entityId: created.id,
    action: "invoice_requested",
    description: `Requested an invoice for ${planCode} (${interval}).`,
    actor: { name: actor.name ?? "plans", role: null }
  });
  return created;
}

export async function listOpenInvoiceRequests() {
  return unscopedPrisma.invoiceRequest.findMany({
    where: { status: "open" },
    include: { company: { select: { id: true, name: true, code: true, status: true } } },
    orderBy: { createdAt: "asc" }
  });
}

async function resolveOpenInvoices(companyId: string, resolvedByName: string, now: Date) {
  await unscopedPrisma.invoiceRequest.updateMany({
    where: { companyId, status: "open" },
    data: { status: "paid", resolvedAt: now, resolvedByName }
  });
}

export const manualBillingProvider: BillingProvider = {
  async onPaymentReceived(companyId: string) {
    const now = new Date();
    const row = await loadCompanyPlan(companyId, now);
    const next = applyMarkPaid(row, now);
    if (row.status === "SUSPENDED") {
      throw new Error("Refusing to mark paid: this company is suspended.");
    }
    await save(companyId, next, { action: "mark_paid", description: "Marked paid by the platform operator.", actorName: "platform" });
    await resolveOpenInvoices(companyId, "platform", now);
  },
  async onPaymentFailedOrLapsed(companyId: string) {
    const now = new Date();
    const row = await loadCompanyPlan(companyId, now);
    if (row.status === "SUSPENDED") throw new Error("Refusing to mark unpaid: this company is suspended.");
    const next = applyMarkUnpaid(row, now);
    await save(companyId, next, { action: "mark_unpaid", description: "Marked unpaid by the platform operator.", actorName: "platform" });
  }
};

export function summarizeAccess(row: CompanyPlanSnapshot, now: Date, flagOn: boolean) {
  return companyAccess(row, now, flagOn);
}

export type { PricedPlanCode };
