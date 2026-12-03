import assert from "node:assert/strict";

import { GET } from "../src/app/api/health/db-host/route";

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
await withEnv({ VERCEL_ENV: "production", DATABASE_URL }, async () => {
  const response = await GET();
  assert.equal(response.status, 404, "production must 404");
  const body = await response.json();
  assertNoSecrets(body);
  assert.doesNotMatch(JSON.stringify(body), new RegExp(HOST.replace(/\./g, "\\.")));
});

await withEnv({ VERCEL_ENV: "preview", DATABASE_URL }, async () => {
  const response = await GET();
  assert.equal(response.status, 200);
  const body = (await response.json()) as { vercelEnv: string; dbHost: string };
  assert.deepEqual(Object.keys(body).sort(), ["dbHost", "vercelEnv"]);
  assert.equal(body.vercelEnv, "preview");
  assert.equal(body.dbHost, HOST);
  assertNoSecrets(body);
});

await withEnv({ DATABASE_URL }, async () => {
  const response = await GET();
  assert.equal(response.status, 200);
  const body = (await response.json()) as { vercelEnv: null; dbHost: string };
  assert.equal(body.vercelEnv, null);
  assert.equal(body.dbHost, HOST);
  assertNoSecrets(body);
});

console.log("Health db-host checks passed.");
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
