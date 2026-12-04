// Wave 2 item 3: the only code that writes drilling summaries. Insert-only (DrillingSummary creates plus ONE AuditLog create; no update, no delete,
// no invoice, revenue, rig or project write). Runs inside runAsCompany(companyId) with the company-scoped client; companyId is also passed explicitly
// on every row. One transaction: a per-company advisory lock, then the plan is rebuilt from the rows that exist inside the transaction (so a re-run
// or a concurrent import is seen), then the rows and the audit entry are written together. Any error rolls everything back.
import type { ScopedDb, ScopedPrismaClient } from "../../../src/lib/db/scoped-prisma";
import { recordAuditLog } from "../../../src/lib/audit";
import { ActorRefusedError, resolveAdminActor, type Actor } from "../seed-master/apply";
import { buildDrillPlan, drillPlanSummary, type DrillPlan } from "./plan";
import type { DrillSheet, Existing } from "./types";

export { ActorRefusedError, resolveAdminActor };
export type { Actor };

export class DrillPlanBlockedError extends Error {
  constructor(readonly plan: DrillPlan) {
    super(`The review sheet has ${plan.errors.length} row-level problem(s); nothing was written.`);
    this.name = "DrillPlanBlockedError";
  }
}

export async function loadDrillExisting(db: ScopedDb): Promise<Existing> {
  const [projects, rigs, stored] = await Promise.all([
    db.project.findMany({ select: { id: true, name: true, clientId: true, client: { select: { name: true } } } }),
    db.rig.findMany({ select: { id: true, rigCode: true } }),
    db.drillingSummary.findMany({ select: { projectId: true, naturalKey: true } })
  ]);
  return {
    projects: projects.map((p) => ({ id: p.id, name: p.name, clientId: p.clientId, clientName: p.client.name })),
    rigs,
    keys: new Set(stored.map((s) => `${s.projectId}\u0000${s.naturalKey}`))
  };
}

export type DrillApplyResult = { summary: ReturnType<typeof drillPlanSummary>; batchId: string | null; created: Array<{ row: string; id: string }>; plan: DrillPlan };
export type DrillApplyContext = { companyId: string; actor: Actor; sheetSha256: string; now?: Date };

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
      const summary = drillPlanSummary(plan);
      // Idempotent re-run: nothing new means nothing written, not even an audit entry.
      if (plan.toAdd.length === 0) return { summary, batchId: null, created: [], plan };

      const created: Array<{ row: string; id: string }> = [];
      for (let i = 0; i < plan.toAdd.length; i += 500) {
        const chunk = plan.toAdd.slice(i, i + 500);
        await tx.drillingSummary.createMany({
          data: chunk.map((a) => ({
            companyId: ctx.companyId, projectId: a.projectId, rigId: a.rigId, workDate: a.workDate, holeNumber: a.holeNumber, plodRef: a.plodRef, areaLocation: a.areaLocation,
            fromMeter: a.fromMeter, toMeter: a.toMeter, metres: a.metres, workHours: a.workHours, packMoveSet: a.packMoveSet,
            billableAmount: "0", entrySource: "IMPORT", importBatchId: batchId, sourceRef: a.sourceRef, naturalKey: a.naturalKey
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
        description: `${ctx.actor.name} imported ${plan.toAdd.length} historical drilling summar${plan.toAdd.length === 1 ? "y" : "ies"} (batch ${batchId}) into ${plan.perProject.size} project(s). Billable amount 0; no invoice or revenue touched.`,
        after: { sheetSha256: ctx.sheetSha256, batchId, ...summary, perProject: Object.fromEntries(plan.perProject) }, actor: ctx.actor
      });
      return { summary, batchId, created, plan };
    },
    { timeout: 120_000, maxWait: 10_000 }
  );
}

/** Read-only: the plan the apply would execute, from the current rows. */
export async function dryRunDrillSheet(db: ScopedPrismaClient, sheet: DrillSheet, now = new Date()): Promise<DrillPlan> {
  return buildDrillPlan(sheet, await loadDrillExisting(db), now);
}
