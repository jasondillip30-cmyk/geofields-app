// Multi-company (Sentinel F1, F9, F11): global models (Role, Company) cannot be used to reach other
// companies' rows. Role and Company rows link to every company, so include / select / _count /
// relation filters / orderBy through them must throw, also when reached from a tenant model.
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";

import { TenantScopeError, runAsCompany } from "../src/lib/db/company-context";
import { createScopedPrisma } from "../src/lib/db/scoped-prisma";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";

const A = "cmp_geofields";
const B = "cmp_mc_b";
const isScopeError = (e: unknown) => e instanceof TenantScopeError || /\[tenant-scope\]/.test(String(e));

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  const db = createScopedPrisma(base);
  try {
    assert.equal(await base.user.count(), 0, "start with an empty disposable database");
    await base.$executeRawUnsafe(`INSERT INTO "Company" (id, name, code, status, "blobPrefix", "updatedAt") VALUES ($1, 'MC Test B', 'mc-test-b', 'ACTIVE', 'c/' || $1 || '/', now())`, B);
    const role = await base.role.create({ data: { name: "MC_SHARED_ROLE" } });
    const mk = (companyId: string, tag: string) => base.user.create({
      data: { companyId, email: `mc-${tag}@example.invalid`, fullName: `MC ${tag}`, passwordHash: `synthetic-${tag}`, role: "OFFICE", roleId: role.id }
    });
    const ua = await mk(A, "a");
    const ub = await mk(B, "b");

    await runAsCompany(A, async () => {
      // Plain Role lookups (the only current call sites) still work and carry no relations.
      const found = await db.role.findUnique({ where: { name: "MC_SHARED_ROLE" } });
      assert.deepEqual(Object.keys(found ?? {}).sort(), ["description", "id", "name"]);
      assert.ok(found && !("users" in found));
      assert.equal((await db.role.findMany({ select: { id: true, name: true } })).length, 1);
      assert.equal(await db.role.count({ where: { name: { startsWith: "MC_" } } }), 1);

      // Role -> users in every shape: refused.
      const roleAttempts: Array<[string, () => Promise<unknown>]> = [
        ["include users", () => db.role.findMany({ include: { users: true } })],
        ["select users", () => db.role.findMany({ select: { users: { select: { email: true, passwordHash: true } } } })],
        ["findUnique include users", () => db.role.findUnique({ where: { id: role.id }, include: { users: true } })],
        ["include _count", () => db.role.findMany({ include: { _count: true } })],
        ["select _count users", () => db.role.findMany({ select: { _count: { select: { users: true } } } })],
        ["where users some", () => db.role.findMany({ where: { users: { some: { email: ub.email } } } })],
        ["where users none (in OR)", () => db.role.findFirst({ where: { OR: [{ users: { none: {} } }] } })],
        ["count where users", () => db.role.count({ where: { users: { some: { companyId: B } } } })],
        ["orderBy users _count", () => db.role.findMany({ orderBy: { users: { _count: "desc" } } })],
        ["fluent .users()", () => db.role.findUnique({ where: { id: role.id } }).users()]
      ];
      for (const [label, run] of roleAttempts) await assert.rejects(run(), isScopeError, `role ${label} must throw`);

      // Tenant -> Role is fine for Role's own columns, but not onward to Role.users.
      const withRole = await db.user.findMany({ include: { roleRef: true } });
      assert.deepEqual(withRole.map((u) => u.id), [ua.id]);
      assert.equal(withRole[0].roleRef?.name, "MC_SHARED_ROLE");
      assert.deepEqual((await db.user.findMany({ where: { roleRef: { name: "MC_SHARED_ROLE" } } })).map((u) => u.id), [ua.id]);
      assert.deepEqual((await db.user.findMany({ where: { roleRef: { is: { name: "MC_SHARED_ROLE" } } } })).map((u) => u.id), [ua.id]);
      const viaTenant: Array<[string, () => Promise<unknown>]> = [
        ["include roleRef.users", () => db.user.findMany({ include: { roleRef: { include: { users: true } } } })],
        ["select roleRef.users", () => db.user.findFirst({ select: { roleRef: { select: { users: { select: { passwordHash: true } } } } } })],
        ["select roleRef._count", () => db.user.findMany({ select: { roleRef: { select: { _count: true } } } })],
        ["where roleRef.users some", () => db.user.findMany({ where: { roleRef: { users: { some: { companyId: B } } } } })],
        ["where roleRef is users", () => db.user.count({ where: { roleRef: { is: { users: { some: { email: ub.email } } } } } })],
        ["orderBy roleRef.users", () => db.user.findMany({ orderBy: { roleRef: { users: { _count: "asc" } } } })],
        ["create include roleRef.users", () => db.user.create({ data: { email: "mc-x@example.invalid", fullName: "x", passwordHash: "x", role: "OFFICE" }, include: { roleRef: { include: { users: true } } } })],
        ["connect Role by users filter", () => db.user.update({ where: { id: ua.id }, data: { roleRef: { connect: { id: role.id, users: { some: { companyId: B } } } as never } } })],
        ["updateMany where roleRef.users", () => db.user.updateMany({ where: { roleRef: { users: { some: { companyId: B } } } }, data: { fullName: "x" } })]
      ];
      for (const [label, run] of viaTenant) await assert.rejects(run(), isScopeError, `user ${label} must throw`);

      // Company is the same: no relation reads through it.
      await assert.rejects(db.company.findUnique({ where: { id: A }, include: { users: true } }), isScopeError);
      await assert.rejects(db.company.findMany({ select: { _count: true } }), isScopeError);
      await assert.rejects(db.user.findMany({ include: { company: { include: { users: true } } } }), isScopeError);
      assert.equal((await db.user.findMany({ include: { company: true } }))[0].company.id, A);

      // Sentinel F5: an interactive transaction's $parent is Prisma's UNEXTENDED client; it must be hidden.
      await db.$transaction(async (tx) => {
        assert.throws(() => (tx as unknown as { $parent: unknown }).$parent, isScopeError, "tx.$parent is hidden");
        assert.ok((await tx.user.findMany()).every((u) => u.companyId === A));
      });
      assert.throws(() => (db as unknown as { $parent: unknown }).$parent, isScopeError);
      assert.throws(() => (db as unknown as { $extends: (x: object) => unknown }).$extends({}), isScopeError, "no re-extension that would drop the wrapper");

      // Linking a Role still works.
      await db.user.update({ where: { id: ua.id }, data: { roleRef: { connect: { id: role.id } } } });

      // F9: an undefined relation value is ignored like Prisma does.
      const c = await db.client.create({ data: { name: "mc-undefined-rel", projects: undefined } });
      assert.equal(c.companyId, A);

      // F11 extras: OR / NOT with B's id, relation filters, cursor and groupBy having stay inside A.
      assert.deepEqual((await db.user.findMany({ where: { OR: [{ id: ub.id }, { id: ua.id }] } })).map((u) => u.id), [ua.id]);
      assert.deepEqual((await db.user.findMany({ where: { NOT: { id: ua.id } } })).length, 0);
      assert.deepEqual(await db.user.findMany({ cursor: { id: ub.id }, take: 5 }), []);
      const groups = await db.user.groupBy({ by: ["role"], _count: { _all: true }, having: { role: { _count: { gte: 1 } } } });
      assert.deepEqual(groups.map((g) => g._count._all), [1]);
    });

    // B's user and its passwordHash were never returned; data untouched.
    assert.equal((await base.user.findUnique({ where: { id: ub.id } }))?.fullName, "MC b");
    console.log("global-model reads passed: Role/Company relation reads (include, select, _count, where, orderBy, fluent, via tenant) refused; plain lookups work");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
