import assert from "node:assert/strict";

import {
  assertNoForeignUsers,
  assertSafePreviewSeedTarget,
  assertSafeSeedTarget,
  describeSeedTarget,
  requireSeedPassword
} from "./lib/seed-safety";
import { requireQaEnv } from "./lib/qa-credentials";

function refuses(env: Record<string, string | undefined>, pattern: RegExp) {
  assert.throws(() => assertSafeSeedTarget(env), pattern);
}

// Refused targets
refuses({ NODE_ENV: "production", DATABASE_URL: "postgresql://u:p@localhost:5432/geofields_qa" }, /NODE_ENV=production/);
refuses({ VERCEL: "1", DATABASE_URL: "postgresql://u:p@localhost:5432/geofields_qa" }, /Vercel/);
refuses({ VERCEL_ENV: "production", DATABASE_URL: "postgresql://u:p@localhost:5432/geofields_qa" }, /Vercel/);
refuses({}, /DATABASE_URL is not set/);
refuses({ DATABASE_URL: "file:./dev.db" }, /PostgreSQL|parseable/);
refuses({ DATABASE_URL: "postgresql://u:p@localhost:5432/geofields_production" }, /production target/);
refuses({ DATABASE_URL: "postgresql://u:p@ep-live-db.example.neon.tech/neondb" }, /production target|not a local host/);
refuses({ DATABASE_URL: "postgresql://u:p@ep-1.example.neon.tech/neondb" }, /not a local host/);
refuses(
  { DATABASE_URL: "postgresql://u:p@ep-1.example.neon.tech/neondb", GEOFIELDS_SEED_ALLOW_REMOTE: "ep-1.example.neon.tech/neondb" },
  /does not look disposable/
);
refuses(
  { DATABASE_URL: "postgresql://u:p@ep-1.example.neon.tech/geofields_qa", GEOFIELDS_SEED_ALLOW_REMOTE: "other-host/geofields_qa" },
  /not a local host/
);

// Listed production hosts are refused even with a remote allow-list and a disposable name
refuses(
  {
    DATABASE_URL: "postgresql://u:p@ep-fake-alpha-00000000.example.neon.tech/geofields_qa",
    GEOFIELDS_SEED_ALLOW_REMOTE: "ep-fake-alpha-00000000.example.neon.tech/geofields_qa",
    GEOFIELDS_PROD_DB_HOSTS: "ep-fake-alpha-00000000.example.neon.tech"
  },
  /production database host/
);

// SF-F2a (Sentinel): the seed uses the shared URL parser, so a ?host= / ?hostaddr= parameter (any case, repeated) or a multi-host URL can no
// longer make a remote database look local for the destructive demo seed. Prod host and pooler host, with and without the prod list set.
{
  const prodHost = "ep-fake-alpha-00000000.example.neon.tech";
  const prodPooler = "ep-fake-alpha-00000000-pooler.example.neon.tech";
  const list = { GEOFIELDS_PROD_DB_HOSTS: prodHost };
  const queries = [`host=${prodHost}`, `hostaddr=203.0.113.9`, `HOST=${prodPooler}`, `HostAddr=${prodHost}`, `host=${prodHost}&host=127.0.0.1`, `sslmode=require&Host=${prodPooler}`];
  for (const query of queries) {
    for (const extra of [{}, list]) {
      refuses({ DATABASE_URL: `postgresql://u:p@127.0.0.1:5432/geofields_qa?${query}`, ...extra }, /Database guard refused: .*query parameter/);
    }
    assert.throws(() => describeSeedTarget(`postgresql://u:p@localhost/geofields_qa?${query}`), /query parameter/, query);
    assert.throws(
      () => assertSafePreviewSeedTarget({ ...{ VERCEL_ENV: "preview", GEOFIELDS_PREVIEW_DB_HOST: "127.0.0.1" }, DATABASE_URL: `postgresql://u:p@127.0.0.1/neondb?${query}`, ...list }),
      /query parameter/,
      query
    );
  }
  refuses({ DATABASE_URL: `postgresql://u:p@127.0.0.1,${prodHost}/geofields_qa`, ...list }, /Database guard refused/);
  // Ordinary parameters still work, and the host reported is the real one.
  assert.equal(describeSeedTarget("postgresql://u:p@127.0.0.1:5432/geofields_qa?sslmode=disable&connect_timeout=5").host, "127.0.0.1");
}

// Allowed targets
assert.equal(assertSafeSeedTarget({ DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/geofields_seed_test" }).isLocal, true);
assert.equal(assertSafeSeedTarget({ DATABASE_URL: "postgresql://u:p@localhost/geofields" }).database, "geofields");
assert.equal(
  assertSafeSeedTarget({
    DATABASE_URL: "postgresql://u:p@ep-1.example.neon.tech/geofields_qa",
    GEOFIELDS_SEED_ALLOW_REMOTE: "ep-1.example.neon.tech/geofields_qa"
  }).isLocal,
  false
);

// Preview-only seed path (used by the Vercel preview build step)
const previewTarget = "ep-fake-bravo-11111111.example.neon.tech";
const previewEnv = {
  VERCEL_ENV: "preview",
  DATABASE_URL: `postgresql://u:p@${previewTarget}/neondb`,
  GEOFIELDS_PROD_DB_HOSTS: "ep-fake-alpha-00000000.example.neon.tech",
  GEOFIELDS_PREVIEW_DB_HOST: previewTarget,
  GEOFIELDS_PREVIEW_SEED_OK: `${previewTarget}/neondb`
};
assert.equal(assertSafePreviewSeedTarget(previewEnv).host, previewTarget);
const previewRefuses = (env: Record<string, string | undefined>, pattern: RegExp) =>
  assert.throws(() => assertSafePreviewSeedTarget(env), pattern);
previewRefuses({ ...previewEnv, VERCEL_ENV: "production" }, /not a Vercel preview build/);
previewRefuses({ ...previewEnv, VERCEL_ENV: undefined }, /not a Vercel preview build/);
previewRefuses({ ...previewEnv, GEOFIELDS_PROD_DB_HOSTS: undefined }, /Fail closed/);
previewRefuses({ ...previewEnv, GEOFIELDS_PROD_DB_HOSTS: previewTarget }, /production database host/);
previewRefuses({ ...previewEnv, GEOFIELDS_PREVIEW_DB_HOST: undefined }, /GEOFIELDS_PREVIEW_DB_HOST is not set/);
previewRefuses({ ...previewEnv, GEOFIELDS_PREVIEW_DB_HOST: "ep-fake-other-22222222.example.neon.tech" }, /does not match GEOFIELDS_PREVIEW_DB_HOST/);
{
  // The refusal for a listed host carries a mask, never the full host.
  assert.throws(
    () => assertSafePreviewSeedTarget({ ...previewEnv, GEOFIELDS_PROD_DB_HOSTS: previewTarget }),
    (error: Error) => /production database host/.test(error.message) && !error.message.includes(previewTarget)
  );
}
previewRefuses({ ...previewEnv, GEOFIELDS_PREVIEW_SEED_OK: undefined }, /has not approved/);
previewRefuses({ ...previewEnv, GEOFIELDS_PREVIEW_SEED_OK: "other-host/neondb" }, /has not approved/);
previewRefuses(
  { ...previewEnv, DATABASE_URL: `postgresql://u:p@${previewTarget}/geofields_production`, GEOFIELDS_PREVIEW_SEED_OK: `${previewTarget}/geofields_production` },
  /production target/
);
// The generic seed check still refuses everything inside Vercel, preview included
refuses({ ...previewEnv }, /Vercel/);

// Seed password comes from the environment only
assert.throws(() => requireSeedPassword({}), /SEED_DEFAULT_PASSWORD/);
assert.throws(() => requireSeedPassword({ SEED_DEFAULT_PASSWORD: "short" }), /at least 12/);
assert.equal(requireSeedPassword({ SEED_DEFAULT_PASSWORD: "synthetic-qa-pass-123" }), "synthetic-qa-pass-123");

// Real-looking data blocks the seed
assert.doesNotThrow(() => assertNoForeignUsers(["usr-admin-001"], ["usr-admin-001", "usr-manager-001"], {}));
assert.throws(() => assertNoForeignUsers(["usr-admin-001", "cl123realuser"], ["usr-admin-001"], {}), /real data/);
assert.doesNotThrow(() =>
  assertNoForeignUsers(["cl123"], ["usr-admin-001"], { GEOFIELDS_SEED_ALLOW_NON_EMPTY: "1" })
);

// Smoke scripts fail fast without credentials
delete process.env.SMOKE_ADMIN_PASSWORD;
assert.throws(() => requireQaEnv("SMOKE_ADMIN_PASSWORD"), /Missing required environment variable/);

console.log("Seed safety checks passed.");
