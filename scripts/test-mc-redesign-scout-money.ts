// Redesign A, Scout QA on ff390f4 (qa/redesign-a-ff390f4.md) F-RA5 and F-RA4, plus the Sentinel sweep gaps the read-only check found on this line
// (mc-forge-notes/sweep-wip.md). Local disposable Postgres, synthetic rows only.
//  F-RA5  L6-L9 project commercial GETs (commercials, change orders, invoices, payments) need finance:view: Field and Staff get 403 even when an
//         Admin turns their cost toggle ON (the toggle never grants). L10 labor-entries stays on finance:edit. Office keeps 200.
//  L4     GET/POST /api/rigs: costRatePerDay / costRatePerHour omitted for roles without finance:view.
//  L5     GET /api/drilling-reports/consumables: unitCost omitted for roles without finance:view.
//  L12    Field's POST /api/inventory/usage-requests 201 has no item.unitCost; Staff keeps it (Jason, 2026-12-05: Staff and Mechanic keep inventory costs).
//  L1     POST /api/projects 201 is shaped like the GET (costs OFF for the creator: the "hidden" marker, never the figure).
//  F-RA4  GET /api/spending/drilling-reports/{id}: billableAmount and movement totalCost OMITTED (not 0) for roles without finance:view.
import assert from "node:assert/strict";
import { PrismaClient, type UserRole } from "@prisma/client";

import * as costRoute from "../src/app/api/admin/cost-visibility/route";
import * as consumables from "../src/app/api/drilling-reports/consumables/route";
import * as usage from "../src/app/api/inventory/usage-requests/route";
import * as projectsApi from "../src/app/api/projects/route";
import * as commercials from "../src/app/api/projects/[projectId]/commercials/route";
import * as changeOrders from "../src/app/api/projects/[projectId]/commercials/change-orders/route";
import * as invoices from "../src/app/api/projects/[projectId]/invoices/route";
import * as payments from "../src/app/api/projects/[projectId]/invoices/[invoiceId]/payments/route";
import * as laborEntries from "../src/app/api/projects/[projectId]/labor-entries/route";
import * as rigsApi from "../src/app/api/rigs/route";
import * as spendingReport from "../src/app/api/spending/drilling-reports/[reportId]/route";
import { isCostKey } from "../src/lib/cost-visibility";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Handler = (r: never, c?: never) => Promise<Response>;

// Checked by name as well as with isCostKey, so a shrunk key list cannot hide a leak.
const MONEY_KEYS = ["billableAmount", "contractRatePerM", "contractDayRate", "contractLumpSumValue", "unitRate", "unitCost", "costRatePerDay", "costRatePerHour", "addedValue", "totalCost", "amount"];
function moneyPaths(value: unknown, path = "$"): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => moneyPaths(v, `${path}[${i}]`));
  if (!value || typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => [...(MONEY_KEYS.includes(k) || isCostKey(k) ? [`${path}.${k}`] : []), ...moneyPaths(v, `${path}.${k}`)]);
}

async function main() {
  const failures: string[] = [];
  const check = async (label: string, fn: () => Promise<void>) => {
    try { await fn(); } catch (error) { failures.push(`${label}: ${(error as Error).message.split("\n")[0]}`); }
  };
  for (const key of ["costRatePerDay", "costRatePerHour", "cost_rate_per_day"]) await check(`L4 ${key} is a cost key`, async () => assert.equal(isCostKey(key), true));

  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    const fx = memberFixtures(base);
    const roles: UserRole[] = ["ADMIN", "OFFICE", "FIELD", "STAFF", "MECHANIC"];
    const users = Object.fromEntries(await Promise.all(roles.map(async (r) => [r, await fx.member(COMPANY_A, `rsm-${r.toLowerCase()}`, r)] as const))) as unknown as Record<UserRole, { id: string; role: UserRole }>;
    const as = async (role: UserRole, path: string, handler: Handler, params: Record<string, string> = {}, method = "GET", body?: unknown) =>
      fx.json(handler(fx.req(path, await fx.token(users[role].id), method, body) as never, fx.params(params) as never));
    const setCosts = async (role: UserRole, value: boolean) => {
      const res = await as("ADMIN", "/api/admin/cost-visibility", costRoute.PUT as never, {}, "PUT", { role, value, expectedValue: !value, reason: "scout money test" });
      assert.equal(res.status, 200, `cost toggle ${role}=${value}: ${JSON.stringify(res.body)}`);
    };

    const client = await base.client.create({ data: { companyId: COMPANY_A, name: "Scout Money Co" } });
    const rig = await base.rig.create({ data: { companyId: COMPANY_A, rigCode: "RSM-RIG", model: "m", serialNumber: "rsm-1", status: "ACTIVE", costRatePerDay: 4411, costRatePerHour: 377 } as never });
    const project = await base.project.create({ data: { companyId: COMPANY_A, clientId: client.id, name: "Scout Money Pit", location: "L", startDate: new Date("2020-01-01"), status: "ACTIVE", assignedRigId: rig.id, contractRatePerM: 7.77, contractDayRate: 1234.56, contractLumpSumValue: 98765.43 } as never });
    await base.projectBillingRateItem.create({ data: { companyId: COMPANY_A, projectId: project.id, itemCode: "METER_DRILLED", label: "Metres", unit: "meter", unitRate: 8731 } });
    await base.user.updateMany({ where: { id: { in: [users.FIELD.id, users.STAFF.id] } }, data: { currentAssignment: "RSM-RIG" } });
    const location = await base.inventoryLocation.create({ data: { companyId: COMPANY_A, name: "RSM Store" } as never });
    const item = await base.inventoryItem.create({ data: { companyId: COMPANY_A, name: "RSM Core Tray", sku: "RSM-TRAY", category: "CONSUMABLES", quantityInStock: 10, unitCost: 25.5, locationId: location.id } as never });
    await base.inventoryMovement.create({ data: { companyId: COMPANY_A, itemId: item.id, movementType: "IN", quantity: 5, unitCost: 25.5, totalCost: 127.5, date: new Date("2025-02-01"), projectId: project.id, locationToId: location.id, performedByUserId: users.OFFICE.id } as never });
    await base.projectChangeOrder.create({ data: { companyId: COMPANY_A, projectId: project.id, description: "Extra hole", addedValue: 2000 } as never });
    const invoice = await base.projectInvoice.create({ data: { companyId: COMPANY_A, projectId: project.id, invoiceNumber: "RSM-INV-1", issueDate: new Date("2025-02-01"), amount: 1000 } as never });
    const report = await base.drillReport.create({ data: { companyId: COMPANY_A, projectId: project.id, rigId: rig.id, clientId: client.id, date: new Date("2025-02-03"), holeNumber: "RSM-H1", areaLocation: "North", fromMeter: 0, toMeter: 10, totalMetersDrilled: 10, workHours: 5, billableAmount: 616.1, approvalStatus: "APPROVED", submittedById: users.FIELD.id } as never });
    await base.inventoryMovement.create({ data: { companyId: COMPANY_A, itemId: item.id, movementType: "OUT", contextType: "DRILLING_REPORT", quantity: 1, unitCost: 25.5, totalCost: 25.5, date: new Date("2025-02-03"), drillReportId: report.id, projectId: project.id, rigId: rig.id, clientId: client.id, locationFromId: location.id, performedByUserId: users.FIELD.id } as never });

    const noMoneyFor = ["FIELD", "STAFF", "MECHANIC"] as const;
    const runChecks = async (phase: string) => {
      // L4 rigs (three GET paths)
      for (const role of noMoneyFor) {
        for (const path of ["/api/rigs", `/api/rigs?projectId=${project.id}`, `/api/rigs?clientId=${client.id}`]) {
          await check(`${phase} L4 ${role} GET ${path}`, async () => {
            const res = await as(role, path, rigsApi.GET as never);
            assert.equal(res.status, 200);
            const row = res.body!.data.find((r: Json) => r.id === rig.id);
            assert.ok(row && row.rigCode === "RSM-RIG", "rig still listed");
            assert.deepEqual(moneyPaths(res.body), [], "no money keys");
          });
        }
      }
      // L5 consumables
      for (const role of ["FIELD", "STAFF"] as const) {
        await check(`${phase} L5 ${role} consumables`, async () => {
          const res = await as(role, `/api/drilling-reports/consumables?projectId=${project.id}`, consumables.GET as never);
          assert.equal(res.status, 200);
          assert.ok(res.body!.data.some((r: Json) => r.itemId === item.id), "pool row still listed");
          assert.deepEqual(moneyPaths(res.body), [], "no money keys");
        });
      }
      // F-RA5 L6-L9 (finance:view only) and L10 (finance:edit)
      const pid = { projectId: project.id };
      const routes: Array<[string, string, Handler, Record<string, string>]> = [
        ["L6 commercials", `/api/projects/${project.id}/commercials`, commercials.GET as never, pid],
        ["L7 change-orders", `/api/projects/${project.id}/commercials/change-orders`, changeOrders.GET as never, pid],
        ["L8 invoices", `/api/projects/${project.id}/invoices`, invoices.GET as never, pid],
        ["L9 payments", `/api/projects/${project.id}/invoices/${invoice.id}/payments`, payments.GET as never, { projectId: project.id, invoiceId: invoice.id }],
        ["L10 labor-entries", `/api/projects/${project.id}/labor-entries`, laborEntries.GET as never, pid]
      ];
      for (const [label, path, handler, params] of routes) {
        for (const role of ["FIELD", "STAFF"] as const) {
          await check(`${phase} ${label} ${role} 403`, async () => {
            const res = await as(role, path, handler, params);
            assert.equal(res.status, 403, `got ${res.status} ${JSON.stringify(res.body).slice(0, 160)}`);
            assert.doesNotMatch(JSON.stringify(res.body), /7\.77|1234\.56|98765\.43|2000|1000/, "no figure in the refusal");
          });
        }
        if (!label.startsWith("L10")) {
          await check(`${phase} ${label} OFFICE 200`, async () => assert.equal((await as("OFFICE", path, handler, params)).status, 200));
        }
      }
      // F-RA4 spending report detail
      for (const role of ["FIELD", "STAFF"] as const) {
        await check(`${phase} F-RA4 ${role} spending report detail`, async () => {
          const res = await as(role, `/api/spending/drilling-reports/${report.id}`, spendingReport.GET as never, { reportId: report.id });
          if (res.status === 403) return; // a refusal is fine
          assert.equal(res.status, 200, JSON.stringify(res.body).slice(0, 160));
          assert.equal(res.body!.data.totalMetersDrilled, 10, "metres stay");
          assert.ok(!("billableAmount" in res.body!.data), "billableAmount omitted, not 0");
          assert.ok(res.body!.data.inventoryMovements.every((m: Json) => !("totalCost" in m)), "movement totalCost omitted, not 0");
        });
      }
    };

    // Defaults (Field/Staff/Mechanic costs OFF)
    await runChecks("default");
    // Office keeps the money
    await check("L4 OFFICE keeps rig rates", async () => {
      const res = await as("OFFICE", "/api/rigs", rigsApi.GET as never);
      const row = res.body!.data.find((r: Json) => r.id === rig.id);
      assert.deepEqual([Number(row.costRatePerDay), Number(row.costRatePerHour)], [4411, 377]);
    });
    await check("L5 OFFICE keeps unitCost", async () => {
      const res = await as("OFFICE", `/api/drilling-reports/consumables?projectId=${project.id}`, consumables.GET as never);
      assert.equal(res.body!.data.find((r: Json) => r.itemId === item.id).unitCost, 25.5);
    });
    await check("F-RA4 OFFICE keeps billableAmount", async () => {
      const res = await as("OFFICE", `/api/spending/drilling-reports/${report.id}`, spendingReport.GET as never, { reportId: report.id });
      assert.equal(res.body!.data.billableAmount, 616.1);
      assert.equal(res.body!.data.inventoryMovements[0].totalCost, 25.5);
    });

    // L12: Field's usage request echo carries no item cost; Staff keeps it.
    const usageBody = { reasonType: "DRILLING_REPORT", projectId: project.id, rigId: rig.id, itemId: item.id, locationId: location.id, quantity: 1, reasonDetails: "Scout money running low" };
    await check("L12 FIELD usage-request POST", async () => {
      const res = await as("FIELD", "/api/inventory/usage-requests", usage.POST as never, {}, "POST", usageBody);
      assert.equal(res.status, 201, JSON.stringify(res.body).slice(0, 200));
      assert.equal(res.body!.data.item.id, item.id, "item still echoed");
      assert.deepEqual(moneyPaths(res.body), [], "no money keys");
    });
    await check("L12 STAFF usage-request POST keeps unitCost", async () => {
      const res = await as("STAFF", "/api/inventory/usage-requests", usage.POST as never, {}, "POST", usageBody);
      assert.equal(res.status, 201, JSON.stringify(res.body).slice(0, 200));
      assert.equal(res.body!.data.item.unitCost, 25.5, "Staff keeps inventory costs (Jason)");
    });

    // L1: project create reply is shaped like the GET. Office with costs OFF: the marker, never the figure; costs ON: the values.
    const newProject = (name: string) => ({ name, clientId: client.id, location: "QA", startDate: "2026-01-01", contractType: "PER_METER", contractRatePerM: 61.25, billingRateItems: [{ itemCode: "METER_DRILLED", label: "Metres", unit: "meter", unitRate: 61.25 }] });
    await check("L1 OFFICE POST costs ON keeps rates", async () => {
      const res = await as("OFFICE", "/api/projects", projectsApi.POST as never, {}, "POST", newProject("RSM Create On"));
      assert.equal(res.status, 201, JSON.stringify(res.body).slice(0, 200));
      assert.equal(Number(res.body!.data.contractRatePerM), 61.25);
    });
    await setCosts("OFFICE", false);
    await check("L1 OFFICE POST costs OFF is shaped", async () => {
      const res = await as("OFFICE", "/api/projects", projectsApi.POST as never, {}, "POST", newProject("RSM Create Off"));
      assert.equal(res.status, 201, JSON.stringify(res.body).slice(0, 200));
      assert.equal(res.body!.data.name, "RSM Create Off");
      assert.doesNotMatch(JSON.stringify(res.body), /61\.25/, "no rate figure in the reply");
    });
    await setCosts("OFFICE", true);

    // F-RA5: an Admin turns the cost toggle ON for Field, Staff and Mechanic. The toggle must never grant anything.
    await setCosts("FIELD", true);
    await setCosts("STAFF", true);
    await setCosts("MECHANIC", true);
    await runChecks("toggle ON");

    if (failures.length) {
      console.error(`redesign scout money: ${failures.length} check(s) failed:\n- ${failures.join("\n- ")}`);
      process.exitCode = 1;
      return;
    }
    console.log("redesign scout money: ok (L1 create, L4, L5, L6-L10, Field L12, F-RA4; defaults and toggle ON)");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
