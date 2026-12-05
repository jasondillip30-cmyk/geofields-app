// F-CT7 (Scout, qa/wave2-cost-toggle-59bd42b.md): purchase requisition estimates count as costs. With costs OFF the requisitions list, detail, create echo and status echo
// hide estimatedTotalCost, line-item estimates, totals and service.estimatedAmount ("hidden"), except a user's OWN requisition while it is SUBMITTED (expenses:manual rule).
// Approved ones are hidden even for the owner, counts stay visible numbers, costs ON is unchanged, and no read or status action ever wipes a stored value. SYNTHETIC data only.
import assert from "node:assert/strict";
import fs from "node:fs";
import { PrismaClient } from "@prisma/client";

import { buildApprovalCandidates } from "../src/app/approvals/approvals-page-utils";
import * as costRoute from "../src/app/api/admin/cost-visibility/route";
import * as requisitions from "../src/app/api/requisitions/route";
import * as requisitionById from "../src/app/api/requisitions/[requisitionId]/route";
import * as requisitionStatus from "../src/app/api/requisitions/[requisitionId]/status/route";
import { formatMoneyOrHidden, isCostKey, moneyNumber, redactCostFields } from "../src/lib/cost-visibility";
import { redactRequisitionMoney } from "../src/lib/cost-visibility-requisitions";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

const hiddenPaths = (v: unknown, path = "$", out: string[] = []): string[] => {
  if (v === "hidden") out.push(path);
  else if (Array.isArray(v)) v.forEach((x) => hiddenPaths(x, `${path}[]`, out));
  else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) hiddenPaths(x, `${path}.${k}`, out);
  return [...new Set(out)];
};

async function main() {
  assertMcTestDatabaseUrl();
  // the redaction rule: extended with the estimate names only (no count is named like them), nothing else changed
  for (const key of ["estimatedTotalCost", "estimatedUnitCost", "approvedTotalCost", "actualPostedCost", "estimatedAmount", "estimated_total_cost"]) assert.ok(isCostKey(key), `${key} is a cost key`);
  for (const key of ["totalCount", "count", "pendingCount", "PENDING_APPROVAL", "movementCount", "quantity", "estimateCurrency", "estimatedAt"]) assert.ok(!isCostKey(key), `${key} stays a plain key`);
  assert.deepEqual(redactCostFields({ counts: { total: 5, totalCount: 5 }, amount: 9 }, false), { counts: { total: "hidden", totalCount: 5 }, amount: "hidden" }, "existing rule unchanged");
  for (const f of ["src/app/api/requisitions/route.ts", "src/app/api/requisitions/[requisitionId]/route.ts", "src/app/api/requisitions/[requisitionId]/status/route.ts"]) {
    assert.doesNotMatch(fs.readFileSync(f, "utf8"), /export const (PATCH|PUT|DELETE)\b/, `${f}: requisitions have no edit endpoint, so no PATCH/PUT path can wipe a hidden value`);
  }
  assert.equal(formatMoneyOrHidden("hidden", (n) => `$${n}`), "Hidden");
  assert.equal(formatMoneyOrHidden(12.5, (n) => `$${n}`), "$12.5");
  assert.equal(moneyNumber("hidden"), 0, "client maths never sees NaN");

  const base = new PrismaClient();
  try {
    const fx = memberFixtures(base);
    const admin = await fx.member(COMPANY_A, "ct7-admin", "ADMIN");
    const manager = await fx.member(COMPANY_A, "ct7-manager", "MANAGER");
    const office = await fx.member(COMPANY_A, "ct7-office", "OFFICE");
    const call = async (who: string, path: string, h: (r: never, c?: never) => Promise<Response>, method = "GET", body?: unknown, ctx?: unknown) =>
      fx.json(h(fx.req(path, await fx.token(who), method, body) as never, ctx as never));

    const location = await base.inventoryLocation.create({ data: { companyId: COMPANY_A, name: "CT7 Store" } });
    const payload = (code: string, status: string, userId: string, estimate: number, extra: Json = {}) => ({
      schemaVersion: 1, requisitionCode: code, type: "INVENTORY_STOCK_UP", status, category: "Materials", stockLocationId: location.id, notes: null,
      submittedAt: new Date().toISOString(), submittedBy: { userId, name: "Fx", role: "OFFICE" },
      approval: { approvedAt: null, approvedBy: null, rejectedAt: null, rejectedBy: null, rejectionReason: null, lineItemMode: "FULL_ONLY" },
      context: {}, lineItems: [{ id: `${code}-l1`, description: "Seal", quantity: 2, estimatedUnitCost: estimate / 2, estimatedTotalCost: estimate, notes: null }],
      totals: { estimatedTotalCost: estimate, approvedTotalCost: status === "APPROVED" ? estimate : 0, actualPostedCost: 0 },
      purchase: { receiptSubmissionId: null, receiptNumber: null, supplierName: null, expenseId: null, movementCount: 0, postedAt: null }, ...extra
    });
    const seed = async (p: Json) => (await base.summaryReport.create({ data: { companyId: COMPANY_A, reportDate: new Date(), reportType: "PURCHASE_REQUISITION", payloadJson: JSON.stringify(p) } })).id;
    const E = { officeSub: 1111.22, mgrSub: 2222.44, officeApproved: 3333.66, officeSvc: 4444.88, mgrSvc: 5555.10, toApprove: 6666.32, officeRejected: 7777.54, mgrRejected: 8888.76, officePosted: 9999.98 };
    const ids = {
      officeSub: await seed(payload("CT7-OFFICE-SUB", "SUBMITTED", office.id, E.officeSub)),
      mgrSub: await seed(payload("CT7-MGR-SUB", "SUBMITTED", manager.id, E.mgrSub)),
      officeApproved: await seed(payload("CT7-OFFICE-APPR", "APPROVED", office.id, E.officeApproved)),
      officeRejected: await seed(payload("CT7-OFFICE-REJ", "REJECTED", office.id, E.officeRejected)),
      mgrRejected: await seed(payload("CT7-MGR-REJ", "REJECTED", manager.id, E.mgrRejected)),
      officePosted: await seed(payload("CT7-OFFICE-POSTED", "PURCHASE_COMPLETED", office.id, E.officePosted)),
      toApprove: await seed(payload("CT7-TO-APPROVE", "SUBMITTED", office.id, E.toApprove)),
      officeSvc: await seed(payload("CT7-OFFICE-SVC", "SUBMITTED", office.id, E.officeSvc, { type: "PROJECT_SERVICE", service: { serviceType: "TRUCK_HIRE", serviceDate: "2026-03-01", estimatedAmount: E.officeSvc, estimateCurrency: "USD", litres: null } })),
      mgrSvc: await seed(payload("CT7-MGR-SVC", "SUBMITTED", manager.id, E.mgrSvc, { type: "PROJECT_SERVICE", service: { serviceType: "TRUCK_HIRE", serviceDate: "2026-03-01", estimatedAmount: E.mgrSvc, estimateCurrency: "USD", litres: null } }))
    };
    const stored = async (id: string) => JSON.parse((await base.summaryReport.findUniqueOrThrow({ where: { id } })).payloadJson) as Json;
    const before = Object.fromEntries(await Promise.all(Object.entries(ids).map(async ([k, id]) => [k, await stored(id)])));
    const list = async (who: string, q = "") => { const r = await call(who, `/api/requisitions${q}`, requisitions.GET as never); assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300)); return r.body!; };
    const row = (body: Json, id: string) => (body.data as Json[]).find((r) => r.id === id)!;
    const detail = async (who: string, id: string) => { const r = await call(who, `/api/requisitions/${id}`, requisitionById.GET as never, "GET", undefined, fx.params({ requisitionId: id })); assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 300)); return r.body!.data as Json; };
    const moneyHidden = (r: Json) => r.totals.estimatedTotalCost === "hidden" && r.totals.approvedTotalCost === "hidden" && r.totals.actualPostedCost === "hidden" && r.lineItems.every((l: Json) => l.estimatedUnitCost === "hidden" && l.estimatedTotalCost === "hidden");
    const moneyShown = (r: Json, estimate: number) => r.totals.estimatedTotalCost === estimate && r.lineItems[0].estimatedTotalCost === estimate && r.lineItems[0].estimatedUnitCost === estimate / 2;

    // costs ON (control): everything is as before, numbers everywhere
    const onList = await list(manager.id);
    for (const [k, e] of Object.entries(E)) assert.ok(moneyShown(row(onList, ids[k as keyof typeof ids]), e), `control: costs ON shows ${k} estimate`);
    assert.equal(row(onList, ids.officeSvc).service.estimatedAmount, E.officeSvc, "control: service estimate shown with costs ON");
    assert.equal((await detail(manager.id, ids.officeSub)).totals.estimatedTotalCost, E.officeSub, "control: detail shows the estimate with costs ON");
    assert.deepEqual(hiddenPaths(onList), [], "control: nothing hidden with costs ON");
    const onCounts = onList.meta.counts;

    // hide costs for Manager and Office
    for (const role of ["MANAGER", "OFFICE"]) {
      const hide = await call(admin.id, "/api/admin/cost-visibility", costRoute.PUT as never, "PUT", { role, value: false, expectedValue: true, reason: "F-CT7" });
      assert.equal(hide.status, 200, JSON.stringify(hide.body).slice(0, 200));
    }

    // Manager (reviewer) with costs OFF: other users' estimates hidden, own SUBMITTED visible and approved hidden
    const mgr = await list(manager.id);
    assert.ok(moneyHidden(row(mgr, ids.officeSub)), "other user's SUBMITTED requisition: estimates hidden");
    assert.ok(moneyHidden(row(mgr, ids.officeApproved)), "other user's APPROVED requisition: estimates hidden");
    assert.ok(moneyShown(row(mgr, ids.mgrSub), E.mgrSub), "own SUBMITTED requisition: estimate visible");
    assert.equal(row(mgr, ids.officeSvc).service.estimatedAmount, "hidden", "other user's service estimate hidden");
    assert.equal(row(mgr, ids.mgrSvc).service.estimatedAmount, E.mgrSvc, "own SUBMITTED service estimate visible");
    assert.equal(row(mgr, ids.officeSvc).service.estimateCurrency, "USD", "non-money service fields stay");
    // approvals queue rows: the same list the Approvals queue loads (status=SUBMITTED, oldest first, paged)
    const queue = await list(manager.id, "?status=SUBMITTED&order=asc&limit=50");
    const queueRows = queue.data as Json[];
    assert.ok(queueRows.every((q) => q.status === "SUBMITTED"), "queue is SUBMITTED only");
    assert.ok(queueRows.length >= 4, "queue has submitted rows");
    for (const r of queueRows) assert.equal(moneyHidden(r), r.submittedBy.userId !== manager.id, `queue row ${r.requisitionCode}: hidden unless it is the viewer's own`);
    assert.doesNotMatch(JSON.stringify(queueRows.filter((r) => r.submittedBy.userId !== manager.id)), new RegExp([E.officeSub, E.toApprove, E.officeSvc].join("|").replace(/\./g, "\\.")), "no other user's estimate anywhere in the queue payload");
    // detail
    assert.ok(moneyHidden(await detail(manager.id, ids.officeSub)), "detail: other user's estimate hidden");
    assert.ok(moneyHidden(await detail(manager.id, ids.officeApproved)), "detail: approved hidden");
    assert.ok(moneyShown(await detail(manager.id, ids.mgrSub), E.mgrSub), "detail: own SUBMITTED visible");
    // counts stay visible numbers (no hidden path under counts / count-like keys)
    assert.deepEqual(mgr.meta.counts, onCounts, "lifecycle counts identical to costs ON");
    assert.equal(typeof mgr.meta.count, "number");
    assert.equal(typeof mgr.meta.counts.total, "number", "counts.total is a number");
    assert.deepEqual(hiddenPaths(mgr.meta), [], "nothing in meta is hidden");
    // the approvals UI candidate builder (priority score / amount) copes with hidden estimates
    const candidates = buildApprovalCandidates({ sortedDrillingRows: [], sortedInventoryBatchRows: [], sortedInventoryRows: [], sortedReceiptSubmissionRows: [], sortedRequisitionRows: queueRows as never, buildHref: () => "/approvals" });
    for (const c of candidates) { assert.ok(Number.isFinite(c.score), `${c.label}: finite score`); assert.ok(Number.isFinite(c.amount as number), `${c.label}: finite amount`); }

    // F-CT7b: an owner sees their own REJECTED requisition's estimates (read-only, like a rejected expense); others and posted ones stay hidden
    assert.ok(moneyHidden(row(mgr, ids.officeRejected)), "reviewer: another user's REJECTED requisition hidden");
    assert.ok(moneyShown(row(mgr, ids.mgrRejected), E.mgrRejected), "owner (manager) sees own REJECTED estimate");
    assert.ok(moneyHidden(row(mgr, ids.officePosted)), "reviewer: posted requisition hidden");
    assert.ok(moneyShown(await detail(manager.id, ids.mgrRejected), E.mgrRejected), "detail: own REJECTED visible");
    assert.ok(moneyHidden(await detail(manager.id, ids.officeRejected)), "detail: another user's REJECTED hidden");

    // Office (submitter) with costs OFF: own SUBMITTED visible, own APPROVED hidden, the manager's hidden
    const off = await list(office.id);
    assert.ok(moneyShown(row(off, ids.officeSub), E.officeSub), "owner sees own SUBMITTED estimate");
    assert.equal(row(off, ids.officeSvc).service.estimatedAmount, E.officeSvc, "owner sees own SUBMITTED service estimate");
    assert.ok(moneyHidden(row(off, ids.officeApproved)), "owner: own APPROVED hidden");
    assert.ok(moneyShown(row(off, ids.officeRejected), E.officeRejected), "owner sees own REJECTED estimate (read-only)");
    assert.ok(moneyHidden(row(off, ids.officePosted)), "owner: own PURCHASE_COMPLETED (posted) hidden");
    assert.ok(moneyHidden(row(off, ids.mgrRejected)), "owner: the manager's REJECTED requisition hidden");
    assert.ok(moneyHidden(row(off, ids.mgrSub)), "owner: the manager's requisition hidden");
    assert.equal(row(off, ids.mgrSvc).service.estimatedAmount, "hidden");

    // own create echo: a user's new SUBMITTED requisition shows their own estimate back, and it is stored in full
    const created = await call(office.id, "/api/requisitions", requisitions.POST as never, "POST", { type: "INVENTORY_STOCK_UP", category: "Materials", stockLocationId: location.id, notes: "ct7", lineItems: [{ description: "Gasket", quantity: 3, estimatedUnitCost: 17.25 }] });
    assert.equal(created.status, 201, JSON.stringify(created.body).slice(0, 300));
    assert.equal(created.body!.data.status, "SUBMITTED");
    assert.equal(created.body!.data.totals.estimatedTotalCost, 51.75, "create echo: own estimate visible");
    assert.equal((await stored(created.body!.data.id)).lineItems[0].estimatedUnitCost, 17.25);

    // status echo: the reviewer approves another user's requisition with costs OFF; the echo hides it, the stored payload keeps the real values
    const approve = await call(manager.id, `/api/requisitions/${ids.toApprove}/status`, requisitionStatus.POST as never, "POST", { action: "approve" }, fx.params({ requisitionId: ids.toApprove }));
    assert.equal(approve.status, 200, JSON.stringify(approve.body).slice(0, 300));
    assert.equal(approve.body!.data.status, "APPROVED");
    assert.ok(moneyHidden(approve.body!.data), "status echo: estimates hidden for a viewer who cannot see them");
    const afterApprove = await stored(ids.toApprove);
    assert.equal(afterApprove.status, "APPROVED");
    assert.equal(afterApprove.totals.estimatedTotalCost, E.toApprove, "approving did not wipe the stored estimate");
    assert.equal(afterApprove.totals.approvedTotalCost, before.toApprove.totals.approvedTotalCost, "approvedTotalCost kept as stored (a number, never \"hidden\")");
    assert.equal(afterApprove.totals.actualPostedCost, 0);
    assert.equal(afterApprove.lineItems[0].estimatedUnitCost, E.toApprove / 2);
    assert.equal(afterApprove.lineItems[0].estimatedTotalCost, E.toApprove);
    // reading under costs OFF never changed any stored payload
    for (const [k, id] of Object.entries(ids)) if (k !== "toApprove") assert.deepEqual(await stored(id), before[k], `${k}: stored payload untouched by redacted reads`);
    assert.ok(!JSON.stringify(await Promise.all(Object.values(ids).map(stored))).includes("hidden"), "no stored payload contains the hidden marker");

    // the helper alone: costs ON returns the row as is; counts never move
    const sample = row(onList, ids.officeSub);
    assert.equal(redactRequisitionMoney(sample, { costsVisible: true, userId: manager.id }), sample);
    assert.equal((redactRequisitionMoney({ ...sample, status: "PURCHASE_COMPLETED", submittedBy: { userId: manager.id } } as Json, { costsVisible: false, userId: manager.id }) as Json).totals.estimatedTotalCost, "hidden", "posted: hidden even for the owner");
    assert.equal((redactRequisitionMoney({ ...sample, status: "APPROVED", submittedBy: { userId: manager.id } } as Json, { costsVisible: false, userId: manager.id }) as Json).totals.estimatedTotalCost, "hidden", "approved: hidden even for the owner");
    assert.equal(redactRequisitionMoney(sample, { costsVisible: false, userId: "" }).totals.estimatedTotalCost, "hidden", "no viewer id never matches an owner");

    // costs back ON: unchanged again
    for (const role of ["MANAGER", "OFFICE"]) {
      const show = await call(admin.id, "/api/admin/cost-visibility", costRoute.PUT as never, "PUT", { role, value: true, expectedValue: false, reason: "F-CT7 restore" });
      assert.equal(show.status, 200, JSON.stringify(show.body).slice(0, 200));
    }
    const back = await list(manager.id);
    assert.ok(moneyShown(row(back, ids.officeSub), E.officeSub) && moneyShown(row(back, ids.officeApproved), E.officeApproved), "costs ON again: estimates visible");
    assert.deepEqual(hiddenPaths(back), []);

    console.log("cost requisitions db passed: with costs OFF the requisitions list, queue, detail and echoes hide other users' estimates and approved ones, own SUBMITTED estimates stay visible, counts stay numbers, stored values are never wiped, costs ON unchanged");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
