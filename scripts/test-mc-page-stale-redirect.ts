// Scout phase-2 F5: a page request with a correctly signed but stale (old sessionVersion) or wrong-company token
// must be redirected to /login, not get a 200 app shell. The middleware marks protected page requests (and strips
// any client-sent marker); the root layout resolves the cookie against the database and redirects.
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";

import { middleware } from "../src/middleware";
import { layoutSessionRedirect } from "../src/lib/auth/page-gate";
import { verifyActiveSessionToken } from "../src/lib/auth/active-session";
import { signSessionClaims, verifySessionToken } from "../src/lib/auth/session";
import { PROTECTED_PAGE_HEADER } from "../src/lib/auth/session-config";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { testSessionToken } from "./lib/mc-session";

const B = "cmp_mc_b";
const MARK = "x-middleware-request-" + PROTECTED_PAGE_HEADER;

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    assert.equal(await base.user.count(), 0, "start with an empty disposable database");
    await base.company.create({ data: { id: B, name: "MC Test B", code: "mc-test-b", status: "ACTIVE", blobPrefix: `c/${B}/` } });
    const user = await base.user.create({ data: { companyId: "cmp_geofields", email: "stale.page@example.invalid", fullName: "Stale", passwordHash: "synthetic-not-a-login", role: "ADMIN" } });
    const good = await testSessionToken(user.id);
    const goodClaims = (await verifySessionToken(good))!;
    const stale = await signSessionClaims({ ...goodClaims, msv: goodClaims.msv + 1 });
    const wrongCompany = await signSessionClaims({ ...goodClaims, companyId: B });

    // Middleware: a signed token on a list page passes, marked with the path; a public page is never marked,
    // even when the client sends the header itself.
    const mw = async (path: string, token: string | null, extra: Record<string, string> = {}) =>
      middleware(new NextRequest("http://localhost" + path, { headers: { ...(token ? { cookie: "gf_session=" + token } : {}), ...extra } }));
    for (const path of ["/projects", "/inventory", "/clients?tab=active"]) {
      const res = await mw(path, stale);
      assert.equal(res.status, 200, "the Edge middleware cannot see the stale version");
      assert.equal(res.headers.get(MARK), path, `${path} is marked for the layout check`);
    }
    const spoof = await mw("/login", stale, { [PROTECTED_PAGE_HEADER]: "/projects" });
    assert.equal(spoof.headers.get(MARK), null, "client copy of the marker is not passed on");
    assert.ok(!(spoof.headers.get("x-middleware-override-headers") ?? "").split(",").includes(PROTECTED_PAGE_HEADER), "marker removed from the request");
    const api = await mw("/api/clients", stale, { [PROTECTED_PAGE_HEADER]: "/projects" });
    assert.equal(api.headers.get(MARK), null, "API requests are not marked (they answer 401 themselves)");
    const none = await mw("/projects", null);
    assert.equal(none.status, 307, "no cookie: middleware redirect as before");

    // Layout decision with the database check.
    for (const [label, token] of [["stale sessionVersion", stale], ["wrong company", wrongCompany]] as const) {
      assert.equal(await verifyActiveSessionToken(token), null, label);
      assert.equal(layoutSessionRedirect({ hasToken: true, active: false, protectedPath: "/projects" }), "/login?next=%2Fprojects", label);
    }
    assert.ok(await verifyActiveSessionToken(good), "a current token stays active");
    assert.equal(layoutSessionRedirect({ hasToken: true, active: true, protectedPath: "/projects" }), null);
    assert.equal(layoutSessionRedirect({ hasToken: true, active: false, protectedPath: null }), null, "public page (/login): render, no loop");
    assert.equal(layoutSessionRedirect({ hasToken: false, active: false, protectedPath: "/projects" }), null);
    assert.equal(layoutSessionRedirect({ hasToken: true, active: false, protectedPath: "//evil.example" }), null, "no protocol-relative target");
    // Deactivated user: also back to login.
    await base.user.update({ where: { id: user.id }, data: { isActive: false, sessionVersion: { increment: 1 } } });
    assert.equal(await verifyActiveSessionToken(good), null);

    console.log("page stale redirect passed: middleware marks protected pages (strips client copies); stale, wrong-company and inactive tokens resolve to a /login redirect");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
