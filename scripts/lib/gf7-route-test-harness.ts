// Shared harness for the GF-7 route-level regression tests (copy of the GF-5 harness with its own port).
// Runs only against a disposable, empty local Postgres (127.0.0.1/geofields_gf7_*), with synthetic data.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { NextRequest } from "next/server";

import type { AuthSession } from "../../src/lib/auth/session-types";

export type Role = AuthSession["role"];

export async function openGf7TestDb() {
  const url = new URL(process.env.DATABASE_URL || "http://invalid");
  assert.equal(process.env.GEOFIELDS_GF7_TEST, "1", "Set GEOFIELDS_GF7_TEST=1 to confirm the disposable DB.");
  assert.equal(url.protocol, "postgresql:");
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.port, process.env.GEOFIELDS_GF7_PG_PORT ?? "55491");
  assert.match(url.pathname, /^\/geofields_gf7_[a-z0-9_]+$/);
  assert.equal(url.search, "");
  if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = randomBytes(32).toString("hex");
  const { prisma } = await import("../../src/lib/prisma");
  const { signSessionToken } = await import("../../src/lib/auth/session");
  // The scoped client refuses raw SQL without a company filter; the DB-name check runs on the base client.
  const { unscopedPrisma } = await import("../../src/lib/db/unscoped");
  const [db] = await unscopedPrisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
  assert.equal("/" + db.name, url.pathname);
  assert.equal(await prisma.user.count(), 0, "Start with an empty disposable database.");

  type UserRow = Awaited<ReturnType<typeof prisma.user.create>>;
  async function user(role: Role, label = role.toLowerCase(), isActive = true) {
    return prisma.user.create({
      data: {
        email: `gf7-${label}-${randomUUID().slice(0, 8)}@example.invalid`,
        fullName: `GF7 ${label}`,
        passwordHash: "synthetic-not-a-login",
        role,
        isActive
      }
    });
  }
  async function token(actor: Pick<UserRow, "id" | "fullName" | "email" | "role" | "companyId" | "sessionVersion">) {
    // A fresh sign-in for this request: the current sessionVersion (a role/active/password edit through the
    // employees route bumps it and ends older tokens; scripts/test-mc-session.ts covers that). Unknown ids keep theirs.
    const current = await prisma.user.findUnique({ where: { id: actor.id }, select: { sessionVersion: true } });
    return signSessionToken({ userId: actor.id, name: actor.fullName, email: actor.email, role: actor.role, companyId: actor.companyId, sv: current?.sessionVersion ?? actor.sessionVersion });
  }
  async function request(path: string, actor: Pick<UserRow, "id" | "fullName" | "email" | "role" | "companyId" | "sessionVersion"> | null, body?: unknown, method?: string) {
    return new NextRequest("http://localhost" + path, {
      method: method || (body === undefined ? "GET" : "POST"),
      headers: { ...(actor ? { cookie: "gf_session=" + (await token(actor)) } : {}), "content-type": "application/json" },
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
  const params = <T extends Record<string, string>>(value: T) => ({ params: Promise.resolve(value) });

  async function baseFixtures() {
    const client = await prisma.client.create({ data: { name: "GF7 Synthetic Client" } });
    const rig = await prisma.rig.create({ data: { rigCode: "GF7-RIG-1", serialNumber: "GF7-RIG-1", model: "QA", status: "ACTIVE" } });
    const project = await prisma.project.create({
      data: { name: "GF7 Synthetic Project", clientId: client.id, assignedRigId: rig.id, location: "QA Site", startDate: new Date("2025-01-01"), status: "ACTIVE" }
    });
    const rate = await prisma.projectBillingRateItem.create({
      data: { projectId: project.id, itemCode: "METERS", label: "Drilling", unit: "meter", unitRate: 100 }
    });
    const location = await prisma.inventoryLocation.create({ data: { name: "GF7 Main Store " + randomUUID().slice(0, 6) } });
    return { client, rig, project, rate, location };
  }

  // Narrow escape hatch for tests that break or restore the schema on purpose (triggers, renamed columns): DDL
  // statements only, on the disposable database already checked above. No client is handed out (Sentinel P2 F8).
  async function ddl(statement: string) {
    assert.match(statement, /^\s*(CREATE|DROP|ALTER)\s/i, "ddl() runs CREATE / DROP / ALTER statements only");
    const [now] = await unscopedPrisma.$queryRaw<Array<{ name: string }>>`SELECT current_database() AS name`;
    assert.equal("/" + now.name, url.pathname, "ddl() only runs on the checked disposable database");
    await unscopedPrisma.$executeRawUnsafe(statement);
  }

  return { prisma, ddl, user, token, request, call, params, baseFixtures };
}
