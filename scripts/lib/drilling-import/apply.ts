// Wave 2 item 3: the only code that writes drilling summaries: DrillingSummary creates, audited replaces of corrected rows (dec4 spec §3), and
// AuditLog creates; no delete, no invoice, revenue, rig or project write. A replace is the ONLY way a summary changes: the table's UPDATE trigger
// refuses every update unless this transaction set geofields.audited_replace (SET LOCAL semantics) AND already wrote the row's replace audit entry. Runs inside runAsCompany(companyId) with the company-scoped client; companyId is also passed explicitly
// on every row. One transaction: a per-company advisory lock, then the plan is rebuilt from the rows that exist inside the transaction (so a re-run
// or a concurrent import is seen), then the rows and the audit entry are written together. Any error rolls everything back.
import type { ScopedDb, ScopedPrismaClient } from "../../../src/lib/db/scoped-prisma";
import { recordAuditLog } from "../../../src/lib/audit";
import { ActorRefusedError, resolveAdminActor, type Actor } from "../seed-master/apply";
import { assertSignOff, recordReplace } from "../replace/audited-replace";
import { buildDrillPlan, drillPlanSummary, naturalKeyOf, type DrillPlan } from "./plan";
import type { DrillSheet, Existing } from "./types";
import type { ContractTerms, RateLine } from "../../../src/lib/billing/summary-billable";

export { ActorRefusedError, resolveAdminActor };
export type { Actor };

export class DrillPlanBlockedError extends Error {
  constructor(readonly plan: DrillPlan) {
    super(`The review sheet has ${plan.errors.length} row-level problem(s); nothing was written.`);
    this.name = "DrillPlanBlockedError";
  }
}

export async function loadDrillExisting(db: ScopedDb): Promise<Existing> {
  const [projects, rigs, stored, rateItems] = await Promise.all([
    db.project.findMany({ select: { id: true, name: true, clientId: true, client: { select: { name: true } }, startDate: true, contractType: true, contractRatePerM: true, contractDayRate: true } }),
    db.rig.findMany({ select: { id: true, rigCode: true } }),
    db.drillingSummary.findMany({
      select: { id: true, projectId: true, naturalKey: true, workDate: true, holeNumber: true, plodRef: true, areaLocation: true, rigId: true, fromMeter: true, toMeter: true, metres: true, workHours: true, packMoveSet: true, billableAmount: true, billableBasis: true }
    }),
    // Billing feed (dec4 §2): the active rate card. Lines still waiting for an FX rate (non-USD original, no booked rate) are held: they leave the summary unpriced.
    db.projectBillingRateItem.findMany({ where: { isActive: true }, select: { projectId: true, itemCode: true, unit: true, unitRate: true, effectiveFrom: true, effectiveTo: true, originalCurrency: true, fxRate: true } })
  ]);
  const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
  const rates = new Map<string, RateLine[]>();
  for (const r of rateItems) {
    // Sentinel SF: a non-USD line without a booked FX rate is HELD, not skipped: skipping would let the contract rate price the summary.
    const held = Boolean(r.originalCurrency && r.originalCurrency.trim().toUpperCase() !== "USD" && r.fxRate == null);
    rates.set(r.projectId, [...(rates.get(r.projectId) ?? []), { itemCode: r.itemCode, unit: r.unit, unitRate: r.unitRate, effectiveFrom: day(r.effectiveFrom), effectiveTo: day(r.effectiveTo), held }]);
  }
  const contracts = new Map<string, ContractTerms>(
    projects.map((p) => [p.id, { contractType: p.contractType, contractRatePerM: p.contractRatePerM, contractDayRate: p.contractDayRate, projectStart: day(p.startDate)! }])
  );
  const fixed = (d: { toFixed(n: number): string } | null) => (d == null ? null : d.toFixed(2));
  return {
    projects: projects.map((p) => ({ id: p.id, name: p.name, clientId: p.clientId, clientName: p.client.name })),
    rigs,
    keys: new Set(stored.map((s) => `${s.projectId}\u0000${s.naturalKey}`)),
    stored: stored.map((s) => ({
      id: s.id, projectId: s.projectId, naturalKey: s.naturalKey, isoDate: s.workDate.toISOString().slice(0, 10), holeNumber: s.holeNumber, plodRef: s.plodRef, areaLocation: s.areaLocation,
      rigId: s.rigId, fromMeter: fixed(s.fromMeter), toMeter: fixed(s.toMeter), metres: fixed(s.metres), workHours: fixed(s.workHours), packMoveSet: fixed(s.packMoveSet),
      billableAmount: fixed(s.billableAmount) ?? "0.00", billableBasis: s.billableBasis
    })),
    billing: { contracts, rates }
  };
}

export type DrillApplyResult = {
  summary: ReturnType<typeof drillPlanSummary>; batchId: string | null; created: Array<{ row: string; id: string }>; replaced: Array<{ row: string; id: string; fields: string[] }>; plan: DrillPlan;
};
/** signOff: the dry-run code. Required whenever the plan has corrections; it must match the plan rebuilt inside the transaction. */
export type DrillApplyContext = { companyId: string; actor: Actor; sheetSha256: string; signOff?: string | null; now?: Date };

export const drillBatchId = (sheetSha256: string) => `drl-${sheetSha256.slice(0, 12)}`;

export async function applyDrillSheet(db: ScopedPrismaClient, sheet: DrillSheet, ctx: DrillApplyContext): Promise<DrillApplyResult> {
  const now = ctx.now ?? new Date();
  const batchId = drillBatchId(ctx.sheetSha256);
  return db.$transaction(
    async (tx) => {
      // Per-company advisory lock before the plan is rebuilt (Scout F1 pattern); released at commit or rollback. The query names "companyId" and
      // binds it because the scoped client only runs raw SQL that does.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"geofields:drilling-import:" + ctx.companyId}, 0)), ${ctx.companyId}::text AS "companyId"`;
      const plan = buildDrillPlan(sheet, await loadDrillExisting(tx), now);
      if (plan.errors.length > 0) throw new DrillPlanBlockedError(plan);
      const signOff = assertSignOff("Import", ctx.sheetSha256, plan.corrections, ctx.signOff);
      const summary = drillPlanSummary(plan);
      // Idempotent re-run: nothing new and nothing corrected means nothing written, not even an audit entry.
      if (plan.toAdd.length === 0 && plan.corrections.length === 0) return { summary, batchId: null, created: [], replaced: [], plan };

      const created: Array<{ row: string; id: string }> = [];
      const replaced: DrillApplyResult["replaced"] = [];
      if (plan.corrections.length > 0) {
        // Open the audited replace path for THIS transaction only (is_local = true: reset at commit or rollback). The trigger also requires the
        // row's replace audit entry written earlier in the same transaction, so the old values are always in the log before the row changes.
        await tx.$executeRaw`SELECT set_config('geofields.audited_replace', ${batchId}, true), ${ctx.companyId}::text AS "companyId"`;
        for (const c of plan.corrections) {
          const a = plan.replacements.get(c.id);
          if (!a) throw new Error("Safety stop: a planned correction has no replacement values.");
          await recordReplace(tx, { module: "drilling-replace", batch: batchId, signOff, actor: ctx.actor }, c);
          const row = await tx.drillingSummary.update({
            where: { id: c.id },
            data: {
              rigId: a.rigId, plodRef: a.plodRef, areaLocation: a.areaLocation, fromMeter: a.fromMeter, toMeter: a.toMeter, metres: a.metres, workHours: a.workHours, packMoveSet: a.packMoveSet,
              ...(a.billableBasis !== undefined ? { billableAmount: a.billableAmount, billableBasis: a.billableBasis } : {}),
              naturalKey: naturalKeyOf([a.isoDate, a.holeNumber, a.plodRef, a.fromMeter, a.toMeter, a.metres, a.workHours, a.packMoveSet, a.areaLocation])
            } as never
          });
          if (row.companyId !== ctx.companyId) throw new Error("Safety stop: a replaced summary is not in the target company.");
          replaced.push({ row: c.row, id: c.id, fields: c.changes.map((x) => x.field) });
        }
      }
      for (let i = 0; i < plan.toAdd.length; i += 500) {
        const chunk = plan.toAdd.slice(i, i + 500);
        await tx.drillingSummary.createMany({
          data: chunk.map((a) => ({
            companyId: ctx.companyId, projectId: a.projectId, rigId: a.rigId, workDate: a.workDate, holeNumber: a.holeNumber, plodRef: a.plodRef, areaLocation: a.areaLocation,
            fromMeter: a.fromMeter, toMeter: a.toMeter, metres: a.metres, workHours: a.workHours, packMoveSet: a.packMoveSet,
            billableAmount: a.billableAmount ?? "0", billableBasis: a.billableBasis ?? null, entrySource: "IMPORT", importBatchId: batchId, sourceRef: a.sourceRef, naturalKey: a.naturalKey
          })) as never
        });
      }
      const written = await tx.drillingSummary.findMany({ where: { importBatchId: batchId }, select: { id: true, companyId: true, projectId: true, naturalKey: true } });
      if (written.some((w) => w.companyId !== ctx.companyId)) throw new Error("Safety stop: a created summary is not in the target company.");
      const idByKey = new Map(written.map((w) => [`${w.projectId}\u0000${w.naturalKey}`, w.id]));
      for (const a of plan.toAdd) {
        const id = idByKey.get(`${a.projectId}\u0000${a.naturalKey}`);
        if (!id) throw new Error("Safety stop: a planned summary was not found after the insert.");
        created.push({ row: a.row, id });
      }
      await recordAuditLog({
        db: tx, module: "drilling-import", entityType: "company", entityId: ctx.companyId, action: "import",
        description: `${ctx.actor.name} imported ${plan.toAdd.length} historical drilling summar${plan.toAdd.length === 1 ? "y" : "ies"} and replaced ${replaced.length} corrected summar${replaced.length === 1 ? "y" : "ies"} (batch ${batchId}) in ${plan.perProject.size} project(s). Billable amounts priced once from the rate card in force (internal; counts by basis only); no invoice or revenue touched.`,
        after: { sheetSha256: ctx.sheetSha256, batchId, signOff, ...summary, perProject: Object.fromEntries(plan.perProject) }, actor: ctx.actor
      });
      return { summary, batchId, created, replaced, plan };
    },
    { timeout: 120_000, maxWait: 10_000 }
  );
}

/** Read-only: the plan the apply would execute, from the current rows. */
export async function dryRunDrillSheet(db: ScopedPrismaClient, sheet: DrillSheet, now = new Date()): Promise<DrillPlan> {
  return buildDrillPlan(sheet, await loadDrillExisting(db), now);
}
