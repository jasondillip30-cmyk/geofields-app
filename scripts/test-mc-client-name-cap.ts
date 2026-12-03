// Wave 1: /api/clients caps the name at 200 characters on create and update. Over the cap is a 400 with a clear message
// (it used to reach Postgres and, from about 2.7 KB, fail the unique index with a 500); nothing is written.
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";

import { POST as createClient } from "../src/app/api/clients/route";
import { PUT as updateClient } from "../src/app/api/clients/[clientId]/route";
import { CLIENT_NAME_MAX_LENGTH, CLIENT_NAME_TOO_LONG_MESSAGE } from "../src/lib/client-name";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { testSessionToken } from "./lib/mc-session";

async function main() {
  assertMcTestDatabaseUrl();
  assert.equal(CLIENT_NAME_MAX_LENGTH, 200);
  assert.equal(CLIENT_NAME_TOO_LONG_MESSAGE, "Client name must be 200 characters or fewer.");
  const base = new PrismaClient();
  try {
    assert.equal(await base.user.count(), 0, "start with an empty disposable database");
    const admin = await base.user.create({ data: { companyId: "cmp_geofields", email: "admin-cap@example.invalid", fullName: "Admin Cap", passwordHash: "synthetic-not-a-login", role: "ADMIN" } });
    const cookie = "gf_session=" + (await testSessionToken(admin.id));
    const req = (path: string, method: string, body: unknown) =>
      new NextRequest("http://localhost" + path, { method, headers: { cookie, "content-type": "application/json" }, body: JSON.stringify(body) });
    const create = async (name: unknown) => {
      const res = await createClient(req("/api/clients", "POST", { name }));
      return { status: res.status, body: (await res.json()) as { message?: string; data?: { id: string; name: string } } };
    };
    const update = async (id: string, name: unknown) => {
      const res = await updateClient(req(`/api/clients/${id}`, "PUT", { name }), { params: Promise.resolve({ clientId: id }) });
      return { status: res.status, body: (await res.json()) as { message?: string; data?: { name: string } } };
    };
    const count = () => base.client.count();

    // Create: 200 characters pass (ASCII and 4-byte characters), 201 and far more are a 400 and nothing is written.
    const ok = await create("a".repeat(200));
    assert.equal(ok.status, 201, JSON.stringify(ok.body).slice(0, 200));
    assert.equal(ok.body.data?.name.length, 200);
    const wide = await create("😀".repeat(200)); // 200 characters, 800 bytes
    assert.equal(wide.status, 201, "the cap counts characters, and 800 bytes fits the index");
    assert.equal((await create("  " + "b".repeat(200) + "  ")).status, 201, "trimmed before counting");
    const before = await count();
    for (const length of [201, 2_000, 100_000, 2_000_000]) {
      const r = await create("c".repeat(length));
      assert.deepEqual([r.status, r.body.message], [400, CLIENT_NAME_TOO_LONG_MESSAGE], `create ${length}`);
    }
    assert.equal((await create("😀".repeat(201))).status, 400);
    assert.equal(await count(), before, "nothing written by the refused creates");
    // The old rules are unchanged.
    assert.deepEqual([(await create("")).status, (await create("   ")).status, (await create(42)).status], [400, 400, 400]);
    assert.equal((await create("Normal Client Ltd")).status, 201);

    // Update: same rule; the stored name is untouched by a refused update.
    const id = ok.body.data!.id;
    const longer = await update(id, "d".repeat(201));
    assert.deepEqual([longer.status, longer.body.message], [400, CLIENT_NAME_TOO_LONG_MESSAGE]);
    assert.equal((await base.client.findUniqueOrThrow({ where: { id } })).name, "a".repeat(200), "unchanged");
    const huge = await update(id, "e".repeat(100_000));
    assert.equal(huge.status, 400);
    const fine = await update(id, "f".repeat(200));
    assert.equal(fine.status, 200, JSON.stringify(fine.body).slice(0, 200));
    assert.equal((await base.client.findUniqueOrThrow({ where: { id } })).name, "f".repeat(200));
    assert.equal((await update(id, "")).status, 400, "empty is still refused");
    console.log("client name cap passed: 200 characters on create and update, 201 and up give 400 with the message and write nothing, trimming first, empty still refused");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
