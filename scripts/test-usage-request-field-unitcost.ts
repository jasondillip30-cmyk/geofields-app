// N1 port (company harness; wave1 gate). On the N1 line the POST gate is requireAnyApiPermission([inventory:view, drilling:submit]) with a
// Field-only requester branch, so an ASSIGNED Field user gets 201 and the body must omit item.unitCost (main's gate 403s Field instead).
// Staff, Mechanic and Office keep item.unitCost. Original header follows.
// Field must never receive item.unitCost in POST /api/inventory/usage-requests 201 (Sentinel L12 Field part,
// port of c9462d1). Staff and Mechanic may still see inventory costs (Jason, 2026-12-05).
// On main the POST gate is inventory:view, so Field is 403 today; the 201 body must still be shaped so a
// Field requester cannot be given unitCost if that gate is ever widened.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { openGf5TestDb } from "./lib/gf5-route-test-harness";
import { SINGLE_COMPANY_ID, runAsCompany } from "../src/lib/db/company-context";

async function main() {
  const { prisma, user, request: harnessRequest, call } = await openGf5TestDb();
  const { POST } = await import("../src/app/api/inventory/usage-requests/route");
  try {
  // Fails on c61aae8: the 201 returns serializeUsageRequestForClient raw, including item.unitCost.
  const routeSrc = readFileSync(path.resolve(__dirname, "../src/app/api/inventory/usage-requests/route.ts"), "utf8");
  assert.doesNotMatch(
    routeSrc,
    /return NextResponse\.json\(\{ data: serializeUsageRequestForClient\(created\) \}, \{ status: 201 \}\);/,
    "POST 201 still returns the raw serialized row (item.unitCost would leak to a Field requester)."
  );
  assert.match(
    routeSrc,
    /omitResponseMoneyFields|omitMoneyWithoutFinanceView/,
    "POST 201 must run a money omit (omitResponseMoneyFields or the redesign omitMoneyWithoutFinanceView) for a requester without inventory:view."
  );
  assert.match(
    routeSrc,
    /fieldRequester/,
    "POST 201 must only omit money fields for a Field requester (no inventory:view); Staff and Mechanic keep costs."
  );

  const [office, field, staff, mechanic] = await Promise.all([
    user("OFFICE"), user("FIELD"), user("STAFF"), user("MECHANIC")
  ]);
  await prisma.user.update({ where: { id: field.id }, data: { currentAssignment: "UF-RIG-1" } });
  const client = await prisma.client.create({ data: { name: "Usagefix Synthetic Client" } });
  const rig = await prisma.rig.create({
    data: { rigCode: "UF-RIG-1", serialNumber: "UF-RIG-1", model: "QA", status: "ACTIVE" }
  });
  const project = await prisma.project.create({
    data: {
      name: "Usagefix Synthetic Project",
      clientId: client.id,
      assignedRigId: rig.id,
      location: "QA Site",
      startDate: new Date("2025-01-01"),
      status: "ACTIVE"
    }
  });
  const location = await prisma.inventoryLocation.create({ data: { name: "Usagefix Main Store" } });
  const item = await prisma.inventoryItem.create({
    data: {
      name: "Usagefix Core Tray",
      sku: "UF-TRAY",
      category: "CONSUMABLES",
      quantityInStock: 10,
      unitCost: 25,
      locationId: location.id
    }
  });

  type Actor = typeof field;
  async function request(actor: Actor, path: string, body?: unknown, method?: string) {
    return harnessRequest(path, actor, body, method);
  }

  const usageBody = {
    reasonType: "DRILLING_REPORT",
    projectId: project.id,
    rigId: rig.id,
    itemId: item.id,
    quantity: 1,
    reasonDetails: "Usagefix running low"
  };

  // Assigned Field requester: 201, item still echoed, but no money keys (item.unitCost omitted, never sent as 0).
  const fieldBody = await call(POST(await request(field, "/api/inventory/usage-requests", usageBody)), 201, "field usage POST");
  assert.equal(fieldBody.data.status, "SUBMITTED");
  assert.equal(fieldBody.data.item.id, item.id, "item still echoed");
  assert.ok(!("unitCost" in fieldBody.data.item), "item.unitCost key must be omitted for Field, not 0");
  assert.ok(!JSON.stringify(fieldBody).includes('"unitCost"'), "no unitCost anywhere in the Field 201 body");

  for (const actor of [staff, mechanic, office]) {
    const body = await call(
      POST(await request(actor, "/api/inventory/usage-requests", usageBody)),
      201,
      `${actor.role} usage POST`
    );
    assert.equal(body.data.status, "SUBMITTED");
    assert.equal(body.data.item.id, item.id);
    assert.equal(body.data.item.unitCost, 25, `${actor.role} may see inventory costs`);
  }

  console.log("Usage-request Field unitCost test passed: POST 201 is shaped for Field; Staff, Mechanic and Office keep item.unitCost; Field (assigned) gets 201 with item.unitCost omitted.");
  } finally {
    await prisma.$disconnect();
  }
}

runAsCompany(SINGLE_COMPANY_ID, main).catch((error) => { console.error(error); process.exitCode = 1; });
