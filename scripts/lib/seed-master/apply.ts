// Wave 2 master-data seed: the only code that writes. Client and Project creates, audited replaces of corrected fields (dec4 spec §3), and AuditLog
// creates; never a delete. A replace writes its audit row (old -> new per field) first, then updates the same row, in the same transaction.
// The caller runs this inside runAsCompany(companyId) with the company-scoped client. companyId is ALSO passed explicitly on every create
// (100500 dropped the column default; the scoped client refuses a foreign id) and the id that comes back is checked.
// Everything happens in ONE transaction: the plan is rebuilt from the rows that exist inside the transaction (so a re-run, or a client
// someone created a minute ago, is seen), any error rolls back every row and its audit entry, and the audit entries are written in that
// same transaction. Rigs are never touched: no Rig model is read or written here.
import type { ScopedDb, ScopedPrismaClient } from "../../../src/lib/db/scoped-prisma";
import { recordAuditLog } from "../../../src/lib/audit";
import { resolveScheduledProjectStatus, scheduledProjectCloseout } from "../../../src/lib/project-status-policy";
import { assertSignOff, recordReplace } from "../replace/audited-replace";
import { buildPlan, planSummary, type Plan } from "./plan";
import type { Existing, ParsedSheet } from "./types";

export class PlanBlockedError extends Error {
  constructor(readonly plan: Plan) {
    super(`The review sheet has ${plan.errors.length} row-level problem(s); nothing was written.`);
    this.name = "PlanBlockedError";
  }
}
export class ActorRefusedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActorRefusedError";
  }
}

export type Actor = { id: string; name: string; role: "ADMIN" };

export async function loadExisting(db: ScopedDb): Promise<Existing> {
  const [clients, projects] = await Promise.all([
    db.client.findMany({ select: { id: true, name: true } }),
    db.project.findMany({ select: { id: true, name: true, clientId: true, location: true, startDate: true, endDate: true } })
  ]);
  return { clients, projects };
}

/**
 * The actor must be an active Admin membership of THIS company (found through the scoped client, so another company's Admin is invisible).
 * F-FX1: the address is matched EXACTLY (after trimming and lower-casing both sides, in code). The old lookup used Prisma's case-insensitive
 * `equals`, which is ILIKE, so `_` and `%` in --actor acted as wildcards. The company's active Admins are few, so they are listed and compared here;
 * exactly one must match.
 */
export async function resolveAdminActor(db: ScopedPrismaClient, email: string): Promise<Actor> {
  const wanted = email.trim().toLowerCase();
  if (!wanted) throw new ActorRefusedError("--actor=<email> is required.");
  const admins = await db.user.findMany({
    where: { role: "ADMIN", isActive: true, status: "ACTIVE" },
    select: { id: true, fullName: true, email: true }
  });
  const hits = admins.filter((u) => (u.email ?? "").trim().toLowerCase() === wanted);
  if (hits.length !== 1) throw new ActorRefusedError("The actor is not an active Admin of this company.");
  return { id: hits[0].id, name: hits[0].fullName, role: "ADMIN" };
}

export type ApplyResult = {
  summary: ReturnType<typeof planSummary>;
  created: { clients: Array<{ row: string; id: string }>; projects: Array<{ row: string; id: string }> };
  replaced: Array<{ row: string; table: string; id: string; fields: string[] }>;
  plan: Plan;
};

/** signOff: the code from the dry run. Required whenever the plan has corrections; it must match the plan rebuilt inside the transaction. */
export type ApplyContext = { companyId: string; actor: Actor; sheetSha256: string; signOff?: string | null; now?: Date };

export async function applySheet(db: ScopedPrismaClient, sheet: ParsedSheet, ctx: ApplyContext): Promise<ApplyResult> {
  const now = ctx.now ?? new Date();
  const batchNote = `seed-master sheet ${ctx.sheetSha256.slice(0, 12)}`;
  return db.$transaction(
    async (tx) => {
      // Scout F1: two imports of the same company at once each saw "not there yet" and both created the projects (no unique key on
      // company, client and name). A transaction-scoped advisory lock per company, taken before the plan is rebuilt, makes the second
      // import wait for the first to commit and then see its rows. Released at commit or rollback. The query names "companyId" and binds
      // it because the scoped client only runs raw SQL that does.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${"geofields:seed-master:" + ctx.companyId}, 0)), ${ctx.companyId}::text AS "companyId"`;
      const plan = buildPlan(sheet, await loadExisting(tx), now);
      if (plan.errors.length > 0) throw new PlanBlockedError(plan);
      // The Admin signed off THIS diff: the code must match the plan as it stands inside the transaction (after the lock).
      const signOff = assertSignOff("Seed", ctx.sheetSha256, plan.corrections, ctx.signOff);
      // Idempotent re-run: nothing to create or correct means nothing is written, not even an audit entry.
      if (plan.clientsToAdd.length === 0 && plan.projectsToAdd.length === 0 && plan.corrections.length === 0) return { summary: planSummary(plan), created: { clients: [], projects: [] }, replaced: [], plan };
      const clientIds = new Map<string, string>();
      const created: ApplyResult["created"] = { clients: [], projects: [] };
      const replaced: ApplyResult["replaced"] = [];

      // Audited replace (same id): audit row with every old value first, then the update, both in this transaction.
      for (const c of plan.corrections) {
        await recordReplace(tx, { module: "seed-master-replace", batch: batchNote, signOff, actor: ctx.actor }, c);
        const v = Object.fromEntries(c.changes.map((x) => [x.field, x.new]));
        if (c.table === "Client") {
          const row = await tx.client.update({ where: { id: c.id }, data: { name: v.name! } });
          if (row.companyId !== ctx.companyId) throw new Error("Safety stop: a replaced client is not in the target company.");
        } else {
          const cur = await tx.project.findUniqueOrThrow({ where: { id: c.id }, select: { closedAt: true } });
          const data: Record<string, unknown> = {};
          if ("name" in v) data.name = v.name;
          if ("location" in v) data.location = v.location;
          if ("start_date" in v) data.startDate = new Date(`${v.start_date}T00:00:00Z`);
          if ("end_date" in v) {
            const end = v.end_date ? new Date(`${v.end_date}T00:00:00Z`) : null;
            data.endDate = end;
            data.closedAt = cur.closedAt ?? scheduledProjectCloseout(end, now);
          }
          const row = await tx.project.update({ where: { id: c.id }, data: data as never });
          if (row.companyId !== ctx.companyId) throw new Error("Safety stop: a replaced project is not in the target company.");
        }
        replaced.push({ row: c.row, table: c.table, id: c.id, fields: c.changes.map((x) => x.field) });
      }

      for (const c of plan.clientsToAdd) {
        // companyId is passed explicitly (cast: the scoped input type omits it); the scoped client throws if it names another company.
        const row = await tx.client.create({ data: { companyId: ctx.companyId, name: c.name } as never });
        if (row.companyId !== ctx.companyId) throw new Error("Safety stop: a created client is not in the target company.");
        clientIds.set(c.row, row.id);
        created.clients.push({ row: c.row, id: row.id });
        await recordAuditLog({
          db: tx, module: "clients", entityType: "client", entityId: row.id, action: "create",
          description: `${ctx.actor.name} created Client ${row.name} (${batchNote}, row ${c.row}).`,
          after: { id: row.id, name: row.name, source: "seed-master", row: c.row }, actor: ctx.actor
        });
      }

      for (const p of plan.projectsToAdd) {
        const clientId = p.client.kind === "existing" ? p.client.id : clientIds.get(p.client.row);
        if (!clientId) throw new Error("Safety stop: a project's client was not created.");
        const row = await tx.project.create({
          data: {
            companyId: ctx.companyId, clientId, name: p.name, location: p.location, startDate: p.startDate, endDate: p.endDate,
            closedAt: scheduledProjectCloseout(p.endDate, now), status: resolveScheduledProjectStatus(p.startDate, null, now)
          } as never
        });
        if (row.companyId !== ctx.companyId) throw new Error("Safety stop: a created project is not in the target company.");
        created.projects.push({ row: p.row, id: row.id });
        await recordAuditLog({
          db: tx, module: "projects", entityType: "project", entityId: row.id, action: "create",
          description: `${ctx.actor.name} created Project ${row.name} (${batchNote}, row ${p.row}).`,
          after: { id: row.id, name: row.name, clientId, location: row.location, status: row.status, source: "seed-master", row: p.row }, actor: ctx.actor
        });
      }

      const summary = planSummary(plan);
      await recordAuditLog({
        db: tx, module: "seed-master", entityType: "company", entityId: ctx.companyId, action: "import",
        description: `${ctx.actor.name} ran a master-data import (${batchNote}): ${summary.clientsToAdd} client(s), ${summary.projectsToAdd} project(s) created; ${summary.corrections} correction(s) replaced; ${summary.rigsHeld} rig row(s) held.`,
        after: { sheetSha256: ctx.sheetSha256, signOff, ...summary }, actor: ctx.actor
      });
      return { summary, created, replaced, plan };
    },
    { timeout: 120_000, maxWait: 10_000 }
  );
}

/** Read-only: the plan the apply would execute, from the current rows. */
export async function dryRunSheet(db: ScopedPrismaClient, sheet: ParsedSheet, now = new Date()): Promise<Plan> {
  return buildPlan(sheet, await loadExisting(db), now);
}

