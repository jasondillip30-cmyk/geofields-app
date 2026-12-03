// Sentinel phase-2 F1: the request company context does not leak between requests. Real route handlers are
// served by a Node HTTP server over keep-alive connections (two companies interleaved, sequential on one
// socket and concurrent on several), next to a deliberately unguarded wrapped handler that reports the
// company it sees (a future route that forgot its guard). Control: the old enterWith-only pattern does leak
// along one async chain, the wrapped one does not. Local disposable Postgres only.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";

import { GET as listClients } from "../src/app/api/clients/route";
import { signSessionToken } from "../src/lib/auth/session";
import { bindRequestCompany, currentCompanyId, enterRequestCompanyContext, withCompanyRequest } from "../src/lib/db/company-context";
import { prisma } from "../src/lib/prisma";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { sessionClaimsFor } from "./lib/mc-session";

const A = "cmp_geofields";
const B = "cmp_mc_b";

// A route that forgot its guard: it must see no company, and a query in it must fail.
const probe = withCompanyRequest(async () => Response.json({ company: currentCompanyId() ?? null }));
const probeQuery = withCompanyRequest(async () => {
  try { return Response.json({ count: await prisma.client.count() }); }
  catch (error) { return Response.json({ error: String(error).slice(0, 80) }, { status: 500 }); }
});

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  const sockets = new Set<unknown>();
  const server = http.createServer(async (req, res) => {
    sockets.add(req.socket);
    const url = "http://localhost" + req.url;
    const request = new NextRequest(url, { headers: req.headers.cookie ? { cookie: req.headers.cookie } : {} });
    const path = new URL(url).pathname;
    const response = path === "/api/clients" ? await listClients(request) : path === "/probe" ? await probe() : await probeQuery();
    res.writeHead(response.status, { "content-type": "application/json" });
    res.end(await response.text());
  });
  server.keepAliveTimeout = 30_000;
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  try {
    assert.equal(await base.user.count(), 0, "start with an empty disposable database");
    await base.company.create({ data: { id: B, name: "MC Test B", code: "mc-test-b", status: "ACTIVE", blobPrefix: `c/${B}/` } });
    const token: Record<string, string> = {};
    for (const [c, tag] of [[A, "a"], [B, "b"]] as const) {
      const admin = await base.user.create({ data: { companyId: c, email: `iso-${tag}@example.invalid`, fullName: `Iso ${tag}`, passwordHash: "synthetic", role: "ADMIN" } });
      token[c] = await signSessionToken(sessionClaimsFor(admin));
      for (let i = 0; i < 3; i++) await base.client.create({ data: { companyId: c, name: `iso-${tag}-client-${i}` } });
    }

    const get = (agent: http.Agent, path: string, company?: string) => new Promise<{ status: number; body: any }>((resolve, reject) => { // eslint-disable-line @typescript-eslint/no-explicit-any
      http.get({ host: "127.0.0.1", port, path, agent, headers: company ? { cookie: "gf_session=" + token[company] } : {} }, (res) => {
        let text = "";
        res.on("data", (d) => (text += d));
        res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : null }));
      }).on("error", reject);
    });
    const names = (body: { data: Array<{ name: string }> }) => body.data.map((c) => c.name).sort();
    const expectList = async (agent: http.Agent, company: string) => {
      const r = await get(agent, "/api/clients", company);
      assert.equal(r.status, 200);
      const tag = company === A ? "a" : "b";
      assert.deepEqual(names(r.body), [0, 1, 2].map((i) => `iso-${tag}-client-${i}`), `${company} sees only its clients`);
    };
    const expectBlank = async (agent: http.Agent) => {
      assert.deepEqual((await get(agent, "/probe")).body, { company: null }, "an unguarded handler sees no company");
      const q = await get(agent, "/probe-query");
      assert.equal(q.status, 500);
      assert.match(q.body.error, /tenant-scope/, "a query in an unguarded handler fails closed");
    };

    // Sequential, one keep-alive socket: A, unguarded, B, unguarded, anonymous, unguarded, A again.
    const one = new http.Agent({ keepAlive: true, maxSockets: 1 });
    await expectList(one, A); await expectBlank(one);
    await expectList(one, B); await expectBlank(one);
    assert.equal((await get(one, "/api/clients")).status, 401, "anonymous after authenticated is 401");
    await expectBlank(one);
    await expectList(one, A);
    assert.equal(sockets.size, 1, "all sequential requests shared one connection");
    one.destroy();

    // Concurrent: 90 interleaved requests over 4 keep-alive sockets.
    const four = new http.Agent({ keepAlive: true, maxSockets: 4 });
    await Promise.all(Array.from({ length: 90 }, (_, i) =>
      i % 3 === 0 ? expectList(four, A) : i % 3 === 1 ? expectList(four, B) : expectBlank(four)));
    four.destroy();

    // Control: along one async chain, the old enterWith-only entry leaks into later work; the wrapped one does not.
    const legacyEntry = async () => { enterRequestCompanyContext(); await Promise.resolve(); bindRequestCompany(A); };
    const wrappedEntry = withCompanyRequest(async () => { enterRequestCompanyContext(); await Promise.resolve(); bindRequestCompany(A); });
    await (async () => {
      await wrappedEntry();
      assert.equal(currentCompanyId(), undefined, "wrapped: nothing left behind");
      legacyEntry(); // enterWith runs synchronously in this chain
      await Promise.resolve();
      assert.equal(currentCompanyId(), A, "control: the unwrapped enterWith pattern does leak (what the wrapper prevents)");
    })();

    console.log("context isolation passed: keep-alive sequential (1 socket) and 90 concurrent requests across 2 companies; unguarded handlers see no company and fail closed; enterWith-only control leaks, wrapper does not");
  } finally {
    server.close();
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
