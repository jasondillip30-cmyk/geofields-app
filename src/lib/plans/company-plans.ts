// DB load/save for plan/trial/pilot/invoice/mark-paid. Company writes go through unscoped with an explicit id
// (the scoped client treats Company as read-only).
import { recordAuditLog } from "@/lib/audit";
import type { BillingProvider } from "@/lib/billing/provider";
import { SINGLE_COMPANY_ID } from "@/lib/db/company-context";
import { lockCompanyRow } from "@/lib/db/lock-company";
import { unscopedPrisma } from "@/lib/db/unscoped";
import { prisma } from "@/lib/prisma";
import {
  applyMarkPaid,
  applyMarkUnpaid,
  companyAccess,
  PlanDomainError,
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
  if (!row) throw new PlanDomainError("Company not found.");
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

const TERMINAL_STATUS = new Set(["SUSPENDED", "OFFBOARDING", "DELETED"]);

async function save(companyId: string, next: CompanyPlanSnapshot, audit: { action: string; description: string; actorName?: string; actorId?: string }) {
  await unscopedPrisma.$transaction(async (tx) => {
    await lockCompanyRow(tx, companyId);
    const current = await tx.company.findUniqueOrThrow({ where: { id: companyId }, select: { status: true } });
    if (TERMINAL_STATUS.has(current.status) && next.status !== current.status) {
      throw new PlanDomainError(
        current.status === "SUSPENDED"
          ? "Refusing to mark paid: this company is suspended."
          : `Refusing to mark paid: this company is ${current.status.toLowerCase()}.`
      );
    }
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
    if (TERMINAL_STATUS.has(current.status)) {
      const result = await tx.company.updateMany({
        where: { id: companyId, status: current.status as "SUSPENDED" | "OFFBOARDING" | "DELETED" },
        data
      });
      if (result.count !== 1) throw new PlanDomainError("Refusing to mark paid: this company changed while the update ran.");
    } else {
      const result = await tx.company.updateMany({
        where: { id: companyId, status: { notIn: ["SUSPENDED", "OFFBOARDING", "DELETED"] } },
        data: { ...data, status: next.status as "ACTIVE" | "PENDING_PAYMENT" | "LOCKED_UNPAID" }
      });
      if (result.count !== 1) throw new PlanDomainError("Refusing to mark paid: this company changed while the update ran.");
    }
    await tx.auditLog.create({
      data: {
        companyId,
        module: "billing",
        entityType: "company",
        entityId: companyId,
        action: audit.action,
        description: audit.description,
        actorName: audit.actorName ?? "plans",
        afterValueJson: audit.actorId ? JSON.stringify({ platformAccountId: audit.actorId }) : null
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
  if (!isPricedPlanCode(planCode)) throw new PlanDomainError("Choose a priced plan to request an invoice.");
  const open = await prisma.invoiceRequest.findFirst({ where: { status: "open" }, select: { id: true } });
  if (open) throw new PlanDomainError("You already have an open invoice request.", 409);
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

export async function listCompanyInvoiceRequests() {
  return prisma.invoiceRequest.findMany({
    orderBy: { createdAt: "desc" },
    select: { id: true, planCode: true, planInterval: true, status: true, createdAt: true, resolvedAt: true }
  });
}

export async function listOpenInvoiceRequests() {
  return unscopedPrisma.invoiceRequest.findMany({
    where: { status: "open" },
    include: { company: { select: { id: true, name: true, code: true, status: true, planCode: true } } },
    orderBy: { createdAt: "asc" }
  });
}

async function resolveOpenInvoices(companyId: string, resolvedByName: string, now: Date) {
  await unscopedPrisma.invoiceRequest.updateMany({
    where: { companyId, status: "open" },
    data: { status: "paid", resolvedAt: now, resolvedByName }
  });
}

function refuseTerminal(status: string, verb: "paid" | "unpaid") {
  if (status === "SUSPENDED") throw new PlanDomainError(`Refusing to mark ${verb}: this company is suspended.`);
  if (status === "OFFBOARDING" || status === "DELETED") {
    throw new PlanDomainError(`Refusing to mark ${verb}: this company is ${status.toLowerCase()}.`);
  }
}

export const manualBillingProvider: BillingProvider = {
  async onPaymentReceived(companyId: string, actor) {
    const now = actor?.now ?? new Date();
    const row = await loadCompanyPlan(companyId, now);
    refuseTerminal(row.status, "paid");
    const next = applyMarkPaid(row, now, actor?.planCode);
    await save(companyId, next, {
      action: "mark_paid",
      description: "Marked paid by the platform operator.",
      actorName: actor?.name ?? "platform",
      actorId: actor?.accountId
    });
    await resolveOpenInvoices(companyId, actor?.name ?? "platform", now);
  },
  async onPaymentFailedOrLapsed(companyId: string, actor) {
    const now = actor?.now ?? new Date();
    const row = await loadCompanyPlan(companyId, now);
    refuseTerminal(row.status, "unpaid");
    const next = applyMarkUnpaid(row, now);
    await save(companyId, next, {
      action: "mark_unpaid",
      description: "Marked unpaid by the platform operator.",
      actorName: actor?.name ?? "platform",
      actorId: actor?.accountId
    });
  }
};

export function summarizeAccess(row: CompanyPlanSnapshot, now: Date, flagOn: boolean) {
  return companyAccess(row, now, flagOn);
}

export type { PricedPlanCode };
