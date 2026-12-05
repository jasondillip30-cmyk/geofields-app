// Multi-company phase 1: the fail-closed scoped Prisma client (src/lib/db/scoped-prisma.ts).
// Two companies with synthetic data; acting as A must never read, write, update or delete B's rows,
// and no company context must throw. Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { Prisma, PrismaClient } from "@prisma/client";

import { TenantScopeError, currentCompanyId, runAsCompany } from "../src/lib/db/company-context";
import { TENANT_MODELS, createScopedPrisma, delegateName } from "../src/lib/db/scoped-prisma";
import { assertMcTestDatabaseUrl, seedSyntheticRows } from "./lib/mc-test-db";
import { GLOBAL_MODELS } from "./lib/tenant-schema-guard";

const A = "cmp_geofields";
const B = "cmp_mc_b";
const isScopeError = (e: unknown) => e instanceof TenantScopeError || /\[tenant-scope\]/.test(String(e));
const isNotFound = (e: unknown) => e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2025";
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyDelegate = Record<string, (args?: any) => Promise<any>>;

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  const db = createScopedPrisma(base);
  const asA = <T>(fn: () => Promise<T>) => runAsCompany(A, fn);
  try {
    assert.equal(await base.user.count(), 0, "start with an empty disposable database");
    await base.$executeRawUnsafe(`INSERT INTO "Company" (id, name, code, status, "blobPrefix", "updatedAt") VALUES ($1, 'MC Test B', 'mc-test-b', 'ACTIVE', 'c/' || $1 || '/', now())`, B);
    const a = await seedSyntheticRows(base, { companyId: A, prefix: "mca", skipTables: ["Role"] });
    const b = await seedSyntheticRows(base, { companyId: B, prefix: "mcb", skipTables: ["Role"] });

    // --- Coverage: the extension's tenant list is exactly the schema's tenant models.
    const allModels = Prisma.dmmf.datamodel.models.map((m) => m.name);
    assert.deepEqual([...TENANT_MODELS].sort(), allModels.filter((m) => !(GLOBAL_MODELS as readonly string[]).includes(m)).sort());
    assert.equal(TENANT_MODELS.size, 48); // 42 + UserInvite + JoinLink + DrillingSummary + CostVisibilitySetting + SafetyHoursWorked + InvoiceRequest

    // --- Missing context throws, for tenant models, global models, raw SQL and transactions.
    assert.equal(currentCompanyId(), undefined);
    await assert.rejects(db.client.findMany(), isScopeError);
    await assert.rejects(db.client.create({ data: { name: "no-context" } }), isScopeError);
    await assert.rejects(db.client.count(), isScopeError);
    await assert.rejects(db.role.findMany(), isScopeError);
    await assert.rejects(db.company.findMany(), isScopeError);
    await assert.rejects(db.$queryRaw`SELECT 1`, isScopeError);
    await assert.rejects(db.$transaction(async (tx) => tx.client.findMany()), isScopeError);
    assert.throws(() => runAsCompany("", async () => 1), isScopeError);
    await assert.rejects(asA(async () => runAsCompany(B, async () => 1)), isScopeError, "no company switch inside a context");

    // --- Generic matrix over every tenant model: list / count / unique read / update / delete never reach B.
    for (const model of [...TENANT_MODELS].sort()) {
      const d = (db as unknown as Record<string, AnyDelegate>)[delegateName(model)];
      const baseD = (base as unknown as Record<string, AnyDelegate>)[delegateName(model)];
      const aCount = await baseD.count({ where: { companyId: A } });
      const bCount = await baseD.count({ where: { companyId: B } });
      assert.ok(aCount > 0 && bCount > 0, `${model}: both companies have rows`);
      await asA(async () => {
        const rows = await d.findMany();
        assert.equal(rows.length, aCount, `${model}.findMany returns A's rows only`);
        assert.ok(rows.every((r: { companyId: string }) => r.companyId === A), `${model}.findMany: no B rows`);
        assert.equal(await d.count(), aCount, `${model}.count`);
        assert.equal((await d.aggregate({ _count: { _all: true } }))._count._all, aCount, `${model}.aggregate`);
        const groups = await d.groupBy({ by: ["companyId"], _count: { _all: true } });
        assert.deepEqual(groups.map((g: { companyId: string }) => g.companyId), [A], `${model}.groupBy`);
        await assert.rejects(d.findMany({ where: { companyId: B } }), isScopeError, `${model}: where companyId B throws`);
        const bIds = b.ids.get(model) ?? [];
        if (bIds.length) {
          const bId = bIds[0];
          const key = model === "AppSetting" ? "key" : "id";
          assert.equal(await d.findUnique({ where: { [key]: bId } }), null, `${model}.findUnique(B id) -> null`);
          assert.equal(await d.findFirst({ where: { [key]: bId } }), null, `${model}.findFirst(B id) -> null`);
          await assert.rejects(d.findUniqueOrThrow({ where: { [key]: bId } }), isNotFound);
          await assert.rejects(d.update({ where: { [key]: bId }, data: {} }), isNotFound, `${model}.update(B id)`);
          await assert.rejects(d.delete({ where: { [key]: bId } }), isNotFound, `${model}.delete(B id)`);
          assert.equal((await d.updateMany({ where: { [key]: bId }, data: {} })).count, 0, `${model}.updateMany(B id)`);
          assert.equal((await d.deleteMany({ where: { [key]: bId } })).count, 0, `${model}.deleteMany(B id)`);
          if (key === "id") await assert.rejects(d.findUnique({ where: { companyId_id: { companyId: B, id: bId } } }), isScopeError);
        }
      });
      assert.equal(await baseD.count({ where: { companyId: B } }), bCount, `${model}: B rows untouched`);
    }

    // --- Writes: stamped with A; another company's id in data throws; rows cannot move company.
    const bClient = b.ids.get("Client")![0];
    const bRig = b.ids.get("Rig")![0];
    const aClient = a.ids.get("Client")![0];
    await asA(async () => {
      const c = await db.client.create({ data: { name: "mc-scoped-client" } });
      assert.equal(c.companyId, A, "create stamps A");
      // @ts-expect-error -- the scoped client's types forbid companyId/company in writes; the runtime refusal is tested here
      await assert.rejects(db.client.create({ data: { name: "mc-b-attempt", companyId: B } }), isScopeError);
      // @ts-expect-error -- the scoped client's types forbid companyId/company in writes; the runtime refusal is tested here
      await assert.rejects(db.client.create({ data: { name: "mc-b-rel", company: { connect: { id: B } } } }), isScopeError);
      // @ts-expect-error -- the scoped client's types forbid companyId/company in writes; the runtime refusal is tested here
      await assert.rejects(db.client.update({ where: { id: c.id }, data: { companyId: B } }), isScopeError, "cannot move a row to B");
      await assert.rejects(db.client.updateMany({ data: { companyId: B } }), isScopeError);
      // Checked create input (relation objects): stamped through company.connect.
      const p = await db.project.create({ data: { name: "mc-p", location: "x", startDate: new Date(), client: { connect: { id: aClient } } } });
      assert.equal(p.companyId, A);
      // Connecting B's client is refused (scoped connect finds nothing; the composite FK is the backstop).
      await assert.rejects(db.project.create({ data: { name: "mc-p2", location: "x", startDate: new Date(), client: { connect: { id: bClient } } } }), isNotFound);
      // Unchecked create with B's client id is refused by the composite FK.
      await assert.rejects(db.project.create({ data: { name: "mc-p3", location: "x", startDate: new Date(), clientId: bClient } }), /Foreign key|P2003/);
      // Nested create / createMany / connectOrCreate stamp A on children.
      const nested = await db.client.create({
        data: {
          name: "mc-nested-client",
          projects: {
            create: [{ name: "mc-n1", location: "x", startDate: new Date() }],
            createMany: { data: [{ name: "mc-n2", location: "x", startDate: new Date() }] }
          }
        },
        include: { projects: true }
      });
      assert.equal(nested.projects.length, 2);
      assert.ok(nested.projects.every((row) => row.companyId === A), "nested children stamped A");
      // @ts-expect-error -- the scoped client's types forbid companyId/company in writes; the runtime refusal is tested here
      await assert.rejects(db.client.create({ data: { name: "mc-nb", projects: { createMany: { data: [{ name: "x", location: "x", startDate: new Date(), companyId: B }] } } } }), isScopeError);
      // @ts-expect-error -- the scoped client's types forbid companyId/company in writes; the runtime refusal is tested here
      await assert.rejects(db.client.create({ data: { name: "mc-nb2", projects: { create: { name: "x", location: "x", startDate: new Date(), companyId: B } } } }), isScopeError);
      // Nested connect / connectOrCreate to B's rig fails (P2025); to A's rig works.
      await assert.rejects(db.project.update({ where: { id: p.id }, data: { assignedRig: { connect: { id: bRig } } } }), isNotFound);
      const viaCoc = await db.project.update({
        where: { id: p.id },
        data: { assignedRig: { connectOrCreate: { where: { id: bRig }, create: { rigCode: "MC-COC", model: "m", serialNumber: "MC-COC-SN" } } } },
        include: { assignedRig: true }
      });
      assert.notEqual(viaCoc.assignedRigId, bRig, "connectOrCreate never links B's rig");
      assert.equal(viaCoc.assignedRig?.companyId, A, "connectOrCreate created an A rig instead");
      // Nested update / deleteMany through a parent cannot reach B children.
      await assert.rejects(db.client.update({ where: { id: aClient }, data: { projects: { update: { where: { id: b.ids.get("Project")![0] }, data: { name: "hacked" } } } } }), isNotFound);
      await db.client.update({ where: { id: aClient }, data: { projects: { updateMany: { where: {}, data: { location: "a-only" } } } } });
      // createMany / createManyAndReturn.
      assert.equal((await db.inventorySupplier.createMany({ data: [{ name: "mc-s1" }, { name: "mc-s2" }] })).count, 2);
      // @ts-expect-error -- the scoped client's types forbid companyId/company in writes; the runtime refusal is tested here
      await assert.rejects(db.inventorySupplier.createMany({ data: [{ name: "mc-s3" }, { name: "mc-s4", companyId: B }] }), isScopeError);
      const returned = await db.inventoryLocation.createManyAndReturn({ data: [{ name: "mc-l1" }] });
      assert.equal(returned[0].companyId, A);
      // Upsert: B's AppSetting key is never read or overwritten; with the per-company PK (companyId, key)
      // the same key becomes A's own row. A plain { key } where is lifted to companyId_key.
      const bKey = "mcb-AppSetting-key-1"; // synthetic seeder value (AppSetting has no id column)
      assert.ok(await base.appSetting.findUnique({ where: { companyId_key: { companyId: B, key: bKey } } }), "B has the key");
      const bBefore = await base.appSetting.findUnique({ where: { companyId_key: { companyId: B, key: bKey } } });
      const sameKey = await db.appSetting.upsert({ where: { key: bKey } as never, create: { key: bKey, valueJson: "{}" }, update: { valueJson: '{"x":1}' } });
      assert.equal(sameKey.companyId, A);
      assert.equal(sameKey.valueJson, "{}", "B's row was not the one updated");
      assert.deepEqual(await base.appSetting.findUnique({ where: { companyId_key: { companyId: B, key: bKey } } }), bBefore);
      await assert.rejects(db.appSetting.upsert({ where: { companyId_key: { companyId: B, key: bKey } }, create: { key: bKey, valueJson: "{}" }, update: {} }), isScopeError);
      const up = await db.appSetting.upsert({ where: { companyId_key: { companyId: A, key: "mc-a-setting" } }, create: { key: "mc-a-setting", valueJson: "{}" }, update: { valueJson: "{}" } });
      assert.equal(up.companyId, A);
      // @ts-expect-error -- the scoped client's types forbid companyId/company in writes; the runtime refusal is tested here
      await assert.rejects(db.appSetting.upsert({ where: { key: "mc-a-setting" } as never, create: { key: "x", valueJson: "{}" }, update: { companyId: B } }), isScopeError);
      // Global models: Role read-only; Company read-only and only the current company.
      await assert.rejects(db.role.create({ data: { name: "mc-role" } }), isScopeError);
      assert.deepEqual((await db.company.findMany()).map((c2) => c2.id), [A]);
      await assert.rejects(db.company.findUnique({ where: { id: B } }), isScopeError);
      await assert.rejects(db.company.update({ where: { id: A }, data: { name: "x" } }), isScopeError);
      // Raw SQL.
      await assert.rejects(db.$queryRawUnsafe(`SELECT 1`), isScopeError);
      await assert.rejects(db.$executeRawUnsafe(`DELETE FROM "Client"`), isScopeError);
      await assert.rejects(db.$queryRaw`SELECT count(*) FROM "Client"`, isScopeError);
      await assert.rejects(db.$queryRaw`SELECT count(*) FROM "Client" WHERE "companyId" = ${B}`, isScopeError);
      const raw = await db.$queryRaw<Array<{ n: bigint }>>`SELECT count(*) AS n FROM "Client" WHERE "companyId" = ${A}`;
      assert.equal(Number(raw[0].n), await base.client.count({ where: { companyId: A } }));
      // Interactive and batch transactions keep the scope.
      const inTx = await db.$transaction(async (tx) => {
        const created = await tx.alertCenterState.create({ data: { alertKey: "mc-tx-alert" } });
        assert.equal(created.companyId, A);
        await assert.rejects(tx.client.findMany({ where: { companyId: B } }), isScopeError);
        return tx.client.findMany();
      });
      assert.ok(inTx.length > 0 && inTx.every((row) => row.companyId === A));
      const [count, rows] = await db.$transaction([db.client.count(), db.client.findMany()]);
      assert.equal(count, rows.length);
      assert.ok(rows.every((row) => row.companyId === A));
      // deleteMany with no filter only removes A's rows.
      const bAlerts = await base.alertCenterState.count({ where: { companyId: B } });
      await db.alertCenterState.deleteMany({});
      assert.equal(await base.alertCenterState.count({ where: { companyId: A } }), 0);
      assert.equal(await base.alertCenterState.count({ where: { companyId: B } }), bAlerts);
      // Context propagates through Promise.all and timers inside runAsCompany.
      const parallel = await Promise.all([db.client.count(), new Promise((resolve) => setTimeout(() => resolve(db.client.count()), 5))]);
      assert.equal(parallel[0], parallel[1]);
    });
    assert.equal(currentCompanyId(), undefined, "context ends with runAsCompany");
    assert.equal((await base.client.findUnique({ where: { id: bClient } }))?.companyId, B, "B client untouched");

    // --- Account tables (spec 10 item 4): unreachable except account { select: { id, email } } on a membership.
    const acct = await base.account.create({ data: { email: "scoped.acct@example.invalid", firstName: "Sc", surname: "Oped", passwordHash: "secret-hash" } });
    const member = await base.user.create({ data: { companyId: A, email: "scoped.acct@example.invalid", fullName: "Sc Oped", passwordHash: "x", role: "FIELD", accountId: acct.id } });
    const dbx = db as unknown as Record<string, AnyDelegate>;
    for (const model of ["account", "accountIdentity", "accountRecoveryCode", "accountToken", "loginSession", "accountEvent"]) {
      await assert.rejects(asA(() => dbx[model].findMany({})), isScopeError, `${model} is not reachable from the scoped client`);
    }
    const visible = await asA(() => db.user.findUnique({ where: { id: member.id }, select: { id: true, account: { select: { id: true, email: true } } } }));
    assert.deepEqual(visible?.account, { id: acct.id, email: acct.email }, "membership -> account { id, email } is fine");
    assert.equal((await asA(() => db.user.findMany({ where: { account: { email: acct.email } }, select: { id: true } }))).length, 1, "filter on account email is fine");
    for (const [label, args] of [
      ["include account", { where: { id: member.id }, include: { account: true } }],
      ["select passwordHash", { where: { id: member.id }, select: { account: { select: { passwordHash: true } } } }],
      ["account -> memberships", { where: { id: member.id }, select: { account: { select: { id: true, memberships: true } } } }],
      ["include loginSessions", { where: { id: member.id }, include: { loginSessions: true } }],
      ["where on account.passwordHash", { where: { account: { passwordHash: "secret-hash" } } }],
      ["where through account.memberships", { where: { account: { is: { memberships: { some: { companyId: B } } } } } }],
      ["count loginSessions", { where: { id: member.id }, select: { _count: { select: { loginSessions: true } } } }]
    ] as const) {
      await assert.rejects(asA(() => (db.user.findMany as (a: unknown) => Promise<unknown>)(args)), isScopeError, label);
    }
    await assert.rejects(asA(() => db.user.update({ where: { id: member.id }, data: { accountId: "someone-else" } })), isScopeError, "accountId is not written through the scoped client");
    await assert.rejects(asA(() => db.user.update({ where: { id: member.id }, data: { account: { update: { passwordHash: "x" } } } })), isScopeError, "no nested account writes");
    await assert.rejects(asA(() => db.user.create({ data: { email: "x@example.invalid", fullName: "X Y", passwordHash: "x", role: "FIELD", accountId: acct.id } })), isScopeError);

    console.log(`scoped client passed: ${TENANT_MODELS.size} tenant models x read/count/aggregate/groupBy/findUnique/update/delete/updateMany/deleteMany isolated; writes stamped; nested writes, upsert, raw SQL, transactions and missing context fail closed; account tables unreachable except account { id, email }`);
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
