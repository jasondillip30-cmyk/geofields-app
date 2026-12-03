import assert from "node:assert/strict";
import { NextRequest } from "next/server";

import { getAllowedHomeHref, getDefaultRouteForRole } from "../src/lib/auth/landing";
import { canAccess } from "../src/lib/auth/permissions";
import { getPermissionForPath } from "../src/lib/auth/route-permissions";
import { signSessionToken } from "../src/lib/auth/session";
import { SESSION_COOKIE_NAME } from "../src/lib/auth/session-config";
import type { UserRole } from "../src/lib/types";
import { middleware } from "../src/middleware";

const origin = "https://demo.example.invalid";

async function visit(role: UserRole, path: string) {
  const token = await signSessionToken({ userId: "test-user", name: "Test User", email: "test@example.invalid", role, companyId: "cmp_geofields", sv: 1 });
  return middleware(new NextRequest(new URL(path, origin), { headers: { cookie: `${SESSION_COOKIE_NAME}=${token}` } }));
}

async function main() {
  process.env.AUTH_SECRET = "synthetic-root-access-test-secret";
  assert.equal(getAllowedHomeHref(undefined), "/login");

  for (const role of ["FIELD", "MECHANIC", "STAFF"] as const) {
    const expected = getDefaultRouteForRole(role);
    const destination = new URL(expected, origin);
    const permission = getPermissionForPath(destination.pathname);
    assert.notEqual(destination.pathname, "/");
    assert.ok(permission && canAccess(role, permission), `${role} can access ${expected}`);
    assert.equal(getAllowedHomeHref(role), expected);

    const root = await visit(role, "/");
    assert.equal(root.status, 307);
    assert.equal(root.headers.get("location"), destination.href);
    const landing = await visit(role, expected);
    assert.equal(landing.status, 200);
    assert.equal(landing.headers.get("location"), null);

    const forbidden = await visit(role, "/settings");
    assert.equal(forbidden.status, 307);
    assert.equal(forbidden.headers.get("location"), `${origin}/unauthorized`);
  }

  for (const role of ["ADMIN", "MANAGER", "OFFICE"] as const) {
    const root = await visit(role, "/");
    assert.equal(root.status, 200);
    assert.equal(root.headers.get("location"), null);
  }

  console.log("PASS root role access and unauthorized home links");
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
