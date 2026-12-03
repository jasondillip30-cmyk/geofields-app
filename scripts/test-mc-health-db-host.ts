import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";

import { GET } from "../src/app/api/health/db-host/route";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const HOST = "ep-fake-alpha-00000000.c-5.us-east-1.aws.neon.tech";
const PASSWORD = "super-secret-preview-password";
const DATABASE_URL = `postgresql://preview-user:${PASSWORD}@${HOST}:5432/geofields_preview`;

async function withEnv(env: Record<string, string | undefined>, fn: () => Promise<void>) {
  const keys = ["VERCEL_ENV", "DATABASE_URL", "DATABASE_URL_UNPOOLED"];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) {
    const value = env[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    await fn();
  } finally {
    for (const key of keys) {
      const value = previous[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function assertNoSecrets(body: unknown) {
  const text = JSON.stringify(body);
  assert.doesNotMatch(text, /postgresql:/i);
  assert.doesNotMatch(text, /preview-user/);
  assert.doesNotMatch(text, new RegExp(PASSWORD));
  assert.equal(body && typeof body === "object" && "url" in body ? (body as { url: unknown }).url : undefined, undefined);
  assert.equal(body && typeof body === "object" && "password" in body ? (body as { password: unknown }).password : undefined, undefined);
}

async function main() {
assertMcTestDatabaseUrl();
const base = new PrismaClient();
const fx = memberFixtures(base);
try {
const admin = await fx.member(COMPANY_A, "hdb-admin", "ADMIN");
const manager = await fx.member(COMPANY_A, "hdb-manager", "MANAGER");
const staff = await fx.member(COMPANY_A, "hdb-staff", "FIELD");
const [tAdmin, tManager, tStaff] = await Promise.all([fx.token(admin.id), fx.token(manager.id), fx.token(staff.id)]);
const asAdmin = () => GET(fx.req("/api/health/db-host", tAdmin));
// Sentinel S4: the route needs a signed-in ADMIN (it used to be public), and is no longer a public path in the middleware.
await withEnv({ VERCEL_ENV: "preview", DATABASE_URL }, async () => {
  for (const [who, token, status] of [["nobody", null, 401], ["staff", tStaff, 403], ["manager", tManager, 403]] as const) {
    const response = await GET(fx.req("/api/health/db-host", token));
    assert.equal(response.status, status, who);
    const text = JSON.stringify(await response.json());
    assert.ok(!text.includes(HOST) && !text.includes("dbHost"), `${who}: the host is never in the answer`);
  }
});
const middleware = readFileSync("src/middleware.ts", "utf8");
assert.ok(!middleware.includes("health/db-host"), "not a public path any more");
assert.ok(!readFileSync("scripts/route-guard-allowlist.json", "utf8").includes("health/db-host"), "not an allowlisted public route any more");
await withEnv({ VERCEL_ENV: "production", DATABASE_URL }, async () => {
  const response = await asAdmin();
  assert.equal(response.status, 404, "production must 404");
  const body = await response.json();
  assertNoSecrets(body);
  assert.doesNotMatch(JSON.stringify(body), new RegExp(HOST.replace(/\./g, "\\.")));
});

await withEnv({ VERCEL_ENV: "preview", DATABASE_URL }, async () => {
  const response = await asAdmin();
  assert.equal(response.status, 200);
  const body = (await response.json()) as { vercelEnv: string; dbHost: string };
  assert.deepEqual(Object.keys(body).sort(), ["dbHost", "vercelEnv"]);
  assert.equal(body.vercelEnv, "preview");
  assert.equal(body.dbHost, HOST);
  assertNoSecrets(body);
});

await withEnv({ DATABASE_URL }, async () => {
  const response = await asAdmin();
  assert.equal(response.status, 200);
  const body = (await response.json()) as { vercelEnv: null; dbHost: string };
  assert.equal(body.vercelEnv, null);
  assert.equal(body.dbHost, HOST);
  assertNoSecrets(body);
});

console.log("Health db-host checks passed: Admin only (401 anonymous, 403 Manager and staff), 404 in production, no secrets.");
} finally {
  await base.$disconnect();
}
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
