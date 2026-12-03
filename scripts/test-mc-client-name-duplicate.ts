// Scout F2: a client name that already exists in the company is a 409 with a clear message on create AND update (it was an unhandled
// unique-constraint 500 with an empty body). The unique key is (companyId, name), so the same name in ANOTHER company is fine, and a
// refused request writes nothing. Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";

import { POST as createClient } from "../src/app/api/clients/route";
import { PUT as updateClient } from "../src/app/api/clients/[clientId]/route";
import { CLIENT_NAME_TAKEN_MESSAGE } from "../src/lib/client-name";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const B = "cmp_mc_clientdup_b";

async function main() {
  assertMcTestDatabaseUrl();
  assert.equal(CLIENT_NAME_TAKEN_MESSAGE, "A client with this name already exists. Use a different name.");
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  try {
    await fx.company(B, "MC ClientDup B");
    const adminA = await fx.member(COMPANY_A, "dup-admin-a", "ADMIN");
    const adminB = await fx.member(B, "dup-admin-b", "ADMIN");
    const [tA, tB] = await Promise.all([fx.token(adminA.id), fx.token(adminB.id)]);
    const create = (token: string, name: string) => fx.json(createClient(fx.req("/api/clients", token, "POST", { name })));
    const update = (token: string, id: string, name: string) => fx.json(updateClient(fx.req(`/api/clients/${id}`, token, "PUT", { name }), fx.params({ clientId: id })));

    const first = await create(tA, "Acme Mining Ltd");
    assert.equal(first.status, 201);
    const second = await create(tA, "Other Client");
    assert.equal(second.status, 201);
    const total = await base.client.count();

    // Create with an existing name: 409, the clear message, nothing written, no audit row.
    const auditBefore = await base.auditLog.count({ where: { module: "clients", action: "create" } });
    for (const name of ["Acme Mining Ltd", "  Acme Mining Ltd  "]) {
      const dup = await create(tA, name);
      assert.deepEqual([dup.status, dup.body?.message, dup.body?.code], [409, CLIENT_NAME_TAKEN_MESSAGE, "CLIENT_NAME_TAKEN"], name);
    }
    assert.equal(await base.client.count(), total, "nothing written");
    assert.equal(await base.auditLog.count({ where: { module: "clients", action: "create" } }), auditBefore, "no audit row for a refused create");

    // The same name in ANOTHER company is allowed (the key is per company), and the first company's row is untouched.
    const inB = await create(tB, "Acme Mining Ltd");
    assert.equal(inB.status, 201, "another company may use the name");
    assert.equal((await base.client.findUniqueOrThrow({ where: { id: first.body!.data.id } })).companyId, COMPANY_A);

    // Update: renaming onto an existing name is 409 and the row keeps its name; keeping its own name is fine.
    const clash = await update(tA, second.body!.data.id, "Acme Mining Ltd");
    assert.deepEqual([clash.status, clash.body?.message], [409, CLIENT_NAME_TAKEN_MESSAGE]);
    assert.equal((await base.client.findUniqueOrThrow({ where: { id: second.body!.data.id } })).name, "Other Client", "unchanged");
    assert.equal((await update(tA, second.body!.data.id, "Other Client")).status, 200, "its own name is not a clash");
    assert.equal((await update(tA, second.body!.data.id, "Renamed Client")).status, 200);
    // Company B cannot see or clash with A's rows: renaming B's client to a name only A has is fine.
    assert.equal((await update(tB, inB.body!.data.id, "Renamed Client")).status, 200);
    console.log("client name duplicate passed: create and update with a name that exists in the company are a 409 with a clear message and write nothing; the same name in another company is fine");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
