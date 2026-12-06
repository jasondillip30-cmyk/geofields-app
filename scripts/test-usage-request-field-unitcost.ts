// Field must never receive item.unitCost in POST /api/inventory/usage-requests 201 (Sentinel L12 Field part,
// port of c9462d1). Staff and Mechanic may still see inventory costs (Jason, 2026-12-05).
// On main the POST gate is inventory:view, so Field is 403 today; the 201 body must still be shaped so a
// Field requester cannot be given unitCost if that gate is ever widened.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { POST } from "../src/app/api/inventory/usage-requests/route";
import { signSessionToken } from "../src/lib/auth/session";
import type { AuthSession } from "../src/lib/auth/session-types";
import { prisma } from "../src/lib/prisma";

async function main() {
  const url = new URL(process.env.DATABASE_URL || "http://invalid");
  assert.equal(process.env.GEOFIELDS_USAGE_UNITCOST_TEST, "1", "Set GEOFIELDS_USAGE_UNITCOST_TEST=1 to confirm the disposable DB.");
  assert.equal(url.protocol, "postgresql:");
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.pathname, "/geofields_usagefix_test");
  const [db] = await prisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
  assert.equal(db.name, "geofields_usagefix_test");
  assert.equal(await prisma.user.count(), 0, "Use an empty disposable database.");

  // Fails on c61aae8: the 201 returns serializeUsageRequestForClient raw, including item.unitCost.
  const routeSrc = readFileSync(path.resolve(__dirname, "../src/app/api/inventory/usage-requests/route.ts"), "utf8");
  assert.doesNotMatch(
    routeSrc,
    /return NextResponse\.json\(\{ data: serializeUsageRequestForClient\(created\) \}, \{ status: 201 \}\);/,
    "POST 201 still returns the raw serialized row (item.unitCost would leak to a Field requester)."
  );
  assert.match(
    routeSrc,
    /omitResponseMoneyFields/,
    "POST 201 must run omitResponseMoneyFields for a requester without inventory:view."
  );
  assert.match(
    routeSrc,
    /fieldRequester/,
    "POST 201 must only omit money fields for a Field requester (no inventory:view); Staff and Mechanic keep costs."
  );

  async function user(role: AuthSession["role"]) {
    return prisma.user.create({
      data: {
        email: `${role.toLowerCase()}-usagefix@example.invalid`,
        fullName: `Usagefix ${role}`,
        role,
        passwordHash: "synthetic-not-a-login"
      }
    });
  }
  const [office, field, staff, mechanic] = await Promise.all([
    user("OFFICE"), user("FIELD"), user("STAFF"), user("MECHANIC")
  ]);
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
    const token = await signSessionToken({
      userId: actor.id, role: actor.role, email: actor.email, name: actor.fullName
    });
    return new NextRequest("http://localhost" + path, {
      method: method || (body === undefined ? "GET" : "POST"),
      headers: { cookie: "gf_session=" + token, "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
  }
  async function call(response: Promise<Response> | Response, status: number, label: string) {
    const resolved = await response;
    const text = await resolved.text();
    let json: unknown = null;
    try { json = text ? JSON.parse(text) : null; } catch { json = text; }
    assert.equal(resolved.status, status, `${label}: expected ${status}, got ${resolved.status} ${text.slice(0, 300)}`);
    return json as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  }

  const usageBody = {
    reasonType: "DRILLING_REPORT",
    projectId: project.id,
    rigId: rig.id,
    itemId: item.id,
    quantity: 1,
    reasonDetails: "Usagefix running low"
  };

  await call(POST(await request(field, "/api/inventory/usage-requests", usageBody)), 403, "field usage POST");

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

  console.log("Usage-request Field unitCost test passed: POST 201 is shaped for Field; Staff, Mechanic and Office keep item.unitCost; Field is 403 on the inventory:view gate.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; }).finally(() => prisma.$disconnect());
