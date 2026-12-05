// Wave 2 billing M2: the only code that writes imported rates and contract terms: ProjectBillingRateItem creates, Project contract-field fills (only where the
// project's terms are still empty, guarded in the UPDATE itself) and AuditLog creates. No delete, no update of an existing rate line, no invoice, subscription,
// payment, revenue, client or project create. Runs inside runAsCompany(companyId) with the company-scoped client; companyId is also passed explicitly on every row.
// One transaction: a per-company advisory lock, then the plan is rebuilt from the rows that exist inside the transaction (so a re-run or a concurrent import is
// seen), the sign-off code is checked against THAT plan, then rows and audit entries are written together. Any error rolls everything back.
import type { ScopedDb, ScopedPrismaClient } from "../../../src/lib/db/scoped-prisma";
import { recordAuditLog } from "../../../src/lib/audit";
import { requireCompanyId } from "../../../src/lib/db/company-context";
import { ActorRefusedError, resolveAdminActor, type Actor } from "../seed-master/apply";
import { SignOffMismatchError } from "../replace/audited-replace";
import { buildRatePlan, CONTRACT_STEP_MESSAGE, ratePlanSummary, ratesSignOff, type RatePlan } from "./plan";
import type { Existing, FxLookup, RateSheet } from "./types";

export { ActorRefusedError, resolveAdminActor, SignOffMismatchError };
export type { Actor };

export class RatePlanBlockedError extends Error {
  constructor(readonly plan: RatePlan) {
    super(`The review sheet has ${plan.errors.length} row-level problem(s); nothing was written.`);
    this.name = "RatePlanBlockedError";
  }
}

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const dateOf = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

/** fx: the FxRate source (units of currency per USD). None is wired on this build: non-USD amounts are then withheld, never written. */
export async function loadRatesExisting(db: ScopedDb, fx?: FxLookup): Promise<Existing> {
  // Has the rate-history contract step run? Until it has, the old (projectId, itemCode) unique is still in the database (the scoped client only runs raw SQL that binds "companyId").
  const companyId = requireCompanyId("rates import");
  const [projects, rates, oldUnique] = await Promise.all([
    db.project.findMany({ select: { id: true, name: true, clientId: true, client: { select: { name: true } }, startDate: true, contractType: true, contractRatePerM: true, contractDayRate: true, contractLumpSumValue: true, estimatedMeters: true, estimatedDays: true } }),
    // Every line, active or not: the (projectId, itemCode, effectiveFrom) unique covers inactive lines too.
    db.projectBillingRateItem.findMany({ select: { projectId: true, itemCode: true, unit: true, unitRate: true, effectiveFrom: true, effectiveTo: true, originalAmount: true, originalCurrency: true, fxRate: true, isActive: true } }),
    db.$queryRaw<Array<{ old: boolean }>>`SELECT EXISTS (SELECT 1 FROM pg_indexes WHERE schemaname = current_schema() AND tablename = 'ProjectBillingRateItem' AND indexname = 'ProjectBillingRateItem_projectId_itemCode_key') AS "old", ${companyId}::text AS "companyId"`
  ]);
  return {
    projects: projects.map((p) => ({
      id: p.id, name: p.name, clientId: p.clientId, clientName: p.client.name, startDate: day(p.startDate)!,
      contract: { type: p.contractType, ratePerM: String(p.contractRatePerM), dayRate: String(p.contractDayRate), lumpSum: String(p.contractLumpSumValue), estMetres: String(p.estimatedMeters), estDays: String(p.estimatedDays) }
    })),
    rates: rates.map((r) => ({
      projectId: r.projectId, itemCode: r.itemCode, unit: r.unit, unitRate: String(r.unitRate), effectiveFrom: day(r.effectiveFrom), effectiveTo: day(r.effectiveTo),
      originalAmount: r.originalAmount == null ? null : r.originalAmount.toString(), originalCurrency: r.originalCurrency, fxRate: r.fxRate == null ? null : r.fxRate.toString(), isActive: r.isActive
    })),
    datedLines: !oldUnique[0]?.old,
    ...(fx ? { fx } : {})
  };
}

export type RateApplyResult = {
  summary: ReturnType<typeof ratePlanSummary>; batchId: string | null; signOff: string; plan: RatePlan;
  createdRates: Array<{ row: string; id: string }>; contractsSet: Array<{ row: string; projectId: string }>;
};
export type RateApplyContext = { companyId: string; actor: Actor; sheetSha256: string; signOff: string | null; fx?: FxLookup };

export const rateBatchId = (sheetSha256: string) => `rte-${sheetSha256.slice(0, 12)}`;

export async function applyRateSheet(db: ScopedPrismaClient, sheet: RateSheet, ctx: RateApplyContext): Promise<RateApplyResult> {
  const batchId = rateBatchId(ctx.sheetSha256);
  return db.$transaction(
    async (tx) => {
      // The query names "companyId" and binds it because the scoped client only runs raw SQL that does.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"geofields:rates-import:" + ctx.companyId}, 0)), ${ctx.companyId}::text AS "companyId"`;
      const plan = buildRatePlan(sheet, await loadRatesExisting(tx, ctx.fx));
      if (plan.needsContractStep) throw new Error(`Safety stop: ${CONTRACT_STEP_MESSAGE}`);
      if (plan.errors.length > 0) throw new RatePlanBlockedError(plan);
      // A code is ALWAYS required here (stricter than the older importers' insert-only case), and it must match the plan rebuilt inside this transaction.
      const code = ratesSignOff(ctx.sheetSha256, plan);
      if (!ctx.signOff || ctx.signOff !== code) throw new SignOffMismatchError("Rates import");
      const summary = ratePlanSummary(plan);
      // Idempotent re-run: nothing new means nothing written, not even an audit entry.
      if (plan.toAddRates.length === 0 && plan.contractSets.length === 0) return { summary, batchId: null, signOff: code, plan, createdRates: [], contractsSet: [] };

      const contractsSet: RateApplyResult["contractsSet"] = [];
      for (const c of plan.contractSets) {
        // Guarded fill: matches only while the project's terms are still empty (and in this company), so a concurrent edit makes it 0 rows and rolls everything back.
        const res = await tx.project.updateMany({
          where: { id: c.projectId, companyId: ctx.companyId, contractRatePerM: 0, contractDayRate: 0, contractLumpSumValue: 0, estimatedMeters: 0, estimatedDays: 0 } as never,
          data: {
            contractType: c.after.type, contractRatePerM: Number(c.after.ratePerM), contractDayRate: Number(c.after.dayRate), contractLumpSumValue: Number(c.after.lumpSum),
            ...(c.after.estMetres !== "" ? { estimatedMeters: Number(c.after.estMetres) } : {}), ...(c.after.estDays !== "" ? { estimatedDays: Number(c.after.estDays) } : {})
          } as never
        });
        if (res.count !== 1) throw new Error("Safety stop: a project's contract terms changed while the import ran; nothing was written.");
        contractsSet.push({ row: c.row, projectId: c.projectId });
      }
      for (let i = 0; i < plan.toAddRates.length; i += 500) {
        const chunk = plan.toAddRates.slice(i, i + 500);
        try {
          await tx.projectBillingRateItem.createMany({
            data: chunk.map((a) => ({
              companyId: ctx.companyId, projectId: a.projectId, itemCode: a.itemCode, label: a.label, unit: a.unit, unitRate: Number(a.unitRate), drillingStageLabel: a.stage,
              depthBandStartM: a.depthFrom === null ? null : Number(a.depthFrom), depthBandEndM: a.depthTo === null ? null : Number(a.depthTo), sortOrder: a.sortOrder, isActive: true,
              effectiveFrom: a.effectiveFrom ? dateOf(a.effectiveFrom) : null, effectiveTo: a.effectiveTo ? dateOf(a.effectiveTo) : null,
              originalAmount: a.originalAmount, originalCurrency: a.originalCurrency, fxRate: a.fxRate, fxRateDate: a.fxRateDate ? dateOf(a.fxRateDate) : null, fxSource: a.fxSource
            })) as never
          });
        } catch (e) {
          // On a database that has not had the contract step (20261204180000_wave2_rate_history) the old (projectId, itemCode) unique still allows ONE line per code:
          // refuse clearly instead of surfacing a raw constraint error. The transaction rolls back; nothing is written.
          if ((e as { code?: string }).code === "P2002") throw new Error(`Safety stop: ${CONTRACT_STEP_MESSAGE}`);
          throw e;
        }
      }
      const createdRates: RateApplyResult["createdRates"] = [];
      if (plan.toAddRates.length > 0) {
        const written = await tx.projectBillingRateItem.findMany({
          where: { projectId: { in: [...new Set(plan.toAddRates.map((a) => a.projectId))] }, itemCode: { in: [...new Set(plan.toAddRates.map((a) => a.itemCode))] } },
          select: { id: true, companyId: true, projectId: true, itemCode: true, effectiveFrom: true }
        });
        if (written.some((w) => w.companyId !== ctx.companyId)) throw new Error("Safety stop: a created rate line is not in the target company.");
        const idByKey = new Map(written.map((w) => [`${w.projectId}\u0000${w.itemCode}\u0000${w.effectiveFrom?.toISOString().slice(0, 10) ?? ""}`, w.id]));
        for (const a of plan.toAddRates) {
          const id = idByKey.get(`${a.projectId}\u0000${a.itemCode}\u0000${a.effectiveFrom ?? ""}`);
          if (!id) throw new Error("Safety stop: a planned rate line was not found after the insert.");
          createdRates.push({ row: a.row, id });
        }
      }
      // One audit entry per touched project (its history shows the import; contract values use cost-key names so the audit API hides them from non-Admins) and one for the batch.
      for (const [projectId, p] of plan.perProject) {
        const c = plan.contractSets.find((x) => x.projectId === projectId);
        await recordAuditLog({
          db: tx, module: "rates-import", entityType: "project", entityId: projectId, action: "import",
          description: `${ctx.actor.name} imported ${p.rates} rate line(s)${c ? " and the contract terms" : ""} (batch ${batchId}).`,
          before: c ? { contractType: c.before.type, contractRatePerM: c.before.ratePerM, contractDayRate: c.before.dayRate, contractLumpSumValue: c.before.lumpSum } : undefined,
          after: {
            batchId, rateItemCodes: plan.toAddRates.filter((a) => a.projectId === projectId).map((a) => a.itemCode),
            ...(c ? { contractType: c.after.type, contractRatePerM: c.after.ratePerM, contractDayRate: c.after.dayRate, contractLumpSumValue: c.after.lumpSum } : {})
          }, actor: ctx.actor
        });
      }
      await recordAuditLog({
        db: tx, module: "rates-import", entityType: "company", entityId: ctx.companyId, action: "import",
        description: `${ctx.actor.name} imported ${plan.toAddRates.length} rate line(s) and set contract terms on ${plan.contractSets.length} project(s) (batch ${batchId}) across ${plan.perProject.size} project(s). Insert-only; no invoice, subscription or project created.`,
        after: { sheetSha256: ctx.sheetSha256, batchId, ...summary }, actor: ctx.actor
      });
      return { summary, batchId, signOff: code, plan, createdRates, contractsSet };
    },
    { timeout: 120_000, maxWait: 10_000 }
  );
}

/** Read-only: the plan the apply would execute, from the current rows. */
export async function dryRunRateSheet(db: ScopedPrismaClient, sheet: RateSheet, fx?: FxLookup): Promise<RatePlan> {
  return buildRatePlan(sheet, await loadRatesExisting(db, fx));
}
