// Multi-company phase 2: the exported `prisma` is the scoped client, and the API guard enters the
// company context for the rest of a real route handler. Checks, on real routes:
// - each session sees and writes only its own company's rows (list, create, delete by another company's id);
// - concurrent requests for two companies do not mix contexts; sequential requests in one async chain do not
//   inherit the previous request's company;
// - an unauthenticated request gets 401 and leaves no usable context; outside a request, `prisma` throws.
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";

import { GET as listClients, POST as createClient } from "../src/app/api/clients/route";
import { DELETE as deleteClient } from "../src/app/api/clients/[clientId]/route";
import { signSessionToken } from "../src/lib/auth/session";
import { currentCompanyId } from "../src/lib/db/company-context";
import { prisma } from "../src/lib/prisma";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { sessionClaimsFor } from "./lib/mc-session";

const A = "cmp_geofields";
const B = "cmp_mc_b";

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    assert.equal(await base.user.count(), 0, "start with an empty disposable database");
    await base.company.create({ data: { id: B, name: "MC Test B", code: "mc-test-b", status: "ACTIVE", blobPrefix: `c/${B}/` } });
    const mk = (companyId: string, tag: string) =>
      base.user.create({ data: { companyId, email: `admin-${tag}@example.invalid`, fullName: `Admin ${tag}`, passwordHash: "synthetic-not-a-login", role: "ADMIN" } });
    const [adminA, adminB] = await Promise.all([mk(A, "a"), mk(B, "b")]);
    const [clientA, clientB] = await Promise.all([
      base.client.create({ data: { companyId: A, name: "Same Name Ltd" } }),
      base.client.create({ data: { companyId: B, name: "Same Name Ltd" } })
    ]);
    await base.client.create({ data: { companyId: B, name: "Only In B" } });

    const req = async (path: string, actor: typeof adminA | null, init: { method?: string; body?: unknown } = {}) =>
      new NextRequest("http://localhost" + path, {
        method: init.method ?? (init.body === undefined ? "GET" : "POST"),
        headers: {
          ...(actor ? { cookie: "gf_session=" + (await signSessionToken(sessionClaimsFor(actor))) } : {}),
          "content-type": "application/json"
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) })
      });
    const names = async (res: Response) => {
      assert.equal(res.status, 200, await res.clone().text());
      return ((await res.json()) as { data: Array<{ id: string; name: string; companyId: string }> }).data;
    };

    // Outside any request or runAsCompany: the scoped client refuses to run.
    assert.equal(currentCompanyId(), undefined);
    await assert.rejects(prisma.client.findMany(), /no company context/);

    // List: each company sees only its own rows.
    const listA = await names(await listClients(await req("/api/clients", adminA)));
    assert.deepEqual(listA.map((c) => c.id), [clientA.id]);
    const listB = await names(await listClients(await req("/api/clients", adminB)));
    assert.deepEqual(listB.map((c) => c.id).sort(), [clientB.id, (await base.client.findFirstOrThrow({ where: { name: "Only In B" } })).id].sort());

    // Concurrent: 20 interleaved requests for A and B never mix.
    const results = await Promise.all(
      Array.from({ length: 20 }, async (_, i) => {
        const actor = i % 2 ? adminB : adminA;
        const rows = await names(await listClients(await req("/api/clients", actor)));
        return { expect: actor.companyId, got: [...new Set(rows.map((r) => r.companyId))] };
      })
    );
    for (const r of results) assert.deepEqual(r.got, [r.expect]);

    // Create: the row is stamped with the session's company, whatever the body says.
    const created = await createClient(await req("/api/clients", adminB, { body: { name: "Created By B", companyId: A } }));
    assert.ok([200, 201].includes(created.status), await created.clone().text());
    const row = await base.client.findFirstOrThrow({ where: { name: "Created By B" } });
    assert.equal(row.companyId, B, "created in the session's company");

    // Delete by another company's id: not found, B's row intact.
    const del = await deleteClient(await req(`/api/clients/${clientB.id}`, adminA, { method: "DELETE" }), { params: Promise.resolve({ clientId: clientB.id }) });
    assert.equal(del.status, 404);
    assert.ok(await base.client.findUnique({ where: { id: clientB.id } }));

    // Unauthenticated: 401, and the request context it entered is unbound (no company).
    const anon = await listClients(await req("/api/clients", null));
    assert.equal(anon.status, 401);
    assert.equal(currentCompanyId(), undefined, "a failed guard leaves no company bound");
    await assert.rejects(prisma.client.count(), /no company context/);

    console.log("route scope passed: real routes list/create/delete only in the session's company; 20 concurrent mixed requests isolated; unauthenticated leaves no context");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
