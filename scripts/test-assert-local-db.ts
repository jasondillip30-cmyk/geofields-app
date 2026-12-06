// Unit tests for scripts/lib/assert-local-db.ts. No database connection.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

import { assertLocalDb, assertLocalDbOrPreview, LocalDbGuardError, QA_DB_HOSTS_ENV } from "./lib/assert-local-db";

const remoteHost = ["ep-fake-alpha-000000", "c-5", "us-east-1", "aws", "neon", "tech"].join(".");
const secretUser = "leak_user";
const secretPassword = "leak_password_S3cret";
const secretDb = "leaky_db";
const secretQuery = "sslmode=require";
const remoteUrl = `postgresql://${secretUser}:${secretPassword}@${remoteHost}:5432/${secretDb}?${secretQuery}`;
const localUrl = "postgresql://forgeqa@127.0.0.1:55720/geofields_guard_test";
const secretFragments = [remoteUrl, remoteHost, secretUser, secretPassword, secretDb, secretQuery, "5432/"];

let passed = 0;

function expectRefuse(env: Record<string, string | undefined>, contains: string | RegExp, label: string) {
  let error: unknown;
  try {
    assertLocalDb(env);
  } catch (caught) {
    error = caught;
  }
  assert.ok(error instanceof LocalDbGuardError, `${label}: expected LocalDbGuardError`);
  const message = (error as LocalDbGuardError).message;
  if (typeof contains === "string") {
    assert.match(message, new RegExp(contains.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), `${label}: message should mention ${contains}`);
  } else {
    assert.match(message, contains, `${label}: message should match ${contains}`);
  }
  for (const fragment of secretFragments) {
    assert.equal(message.includes(fragment), false, `${label}: message leaked ${JSON.stringify(fragment)}`);
  }
  // Never mention raw connection details even in generic refuse messages.
  assert.doesNotMatch(message, /postgresql:\/\//i, `${label}: message leaked a URL scheme+slash`);
  passed += 1;
}

function expectAllow(env: Record<string, string | undefined>, label: string) {
  assert.doesNotThrow(() => assertLocalDb(env), label);
  passed += 1;
}

// Remote Neon-shaped host is refused.
expectRefuse(
  { DATABASE_URL: remoteUrl },
  "DATABASE_URL is not a local or allowlisted QA database host",
  "neon-shaped host refused"
);

// PGSERVICE is refused even when DATABASE_URL is local.
expectRefuse(
  { DATABASE_URL: localUrl, PGSERVICE: "geofields-prod" },
  "PGSERVICE is set",
  "PGSERVICE set refused"
);

// Only DATABASE_URL_UNPOOLED pointing at a remote host is refused.
expectRefuse(
  { DATABASE_URL_UNPOOLED: remoteUrl },
  "DATABASE_URL_UNPOOLED is not a local or allowlisted QA database host",
  "UNPOOLED-only remote refused"
);

// NODE_ENV=production is refused even with a local URL.
expectRefuse(
  { DATABASE_URL: localUrl, NODE_ENV: "production" },
  "NODE_ENV is production",
  "NODE_ENV=production refused"
);
expectRefuse(
  { DATABASE_URL: localUrl, NODE_ENV: "Production" },
  "NODE_ENV is production",
  "NODE_ENV=Production refused"
);

// VERCEL set to any value is refused.
expectRefuse(
  { DATABASE_URL: localUrl, VERCEL: "1" },
  "VERCEL is set",
  "VERCEL=1 refused"
);
expectRefuse(
  { DATABASE_URL: localUrl, VERCEL: "" },
  "VERCEL is set",
  "VERCEL empty string refused"
);

// Malformed URL is refused.
expectRefuse(
  { DATABASE_URL: "not-a-url" },
  "DATABASE_URL is not a parseable database URL",
  "malformed URL refused"
);
expectRefuse(
  { DATABASE_URL: "http://127.0.0.1/db" },
  "DATABASE_URL is not a PostgreSQL URL",
  "non-postgres URL refused"
);

// No target at all is refused.
expectRefuse({}, "No database target is set", "no target refused");

// A percent-encoded non-socket host is refused (encoding must not hide a remote host).
expectRefuse(
  { DATABASE_URL: "postgresql://127.0.0.1%2c" + remoteHost + "/db" },
  "DATABASE_URL names more than one host or uses an encoded host",
  "encoded multi-host refused"
);

// Local hosts pass.
expectAllow({ DATABASE_URL: "postgresql://forgeqa@localhost:5432/app" }, "localhost URL allowed");
expectAllow({ DATABASE_URL: localUrl }, "127.0.0.1 URL allowed");
expectAllow({ DATABASE_URL: "postgresql://forgeqa@[::1]:5432/app" }, "::1 URL allowed");

// Unix sockets pass: empty host, path host, and host= socket query param.
expectAllow({ DATABASE_URL: "postgresql:///geofields_guard_test" }, "empty-host socket URL allowed");
expectAllow(
  { DATABASE_URL: "postgresql://forgeqa@%2Fworkspace%2Fpg/geofields_guard_test" },
  "path-host socket URL allowed"
);
expectAllow(
  { DATABASE_URL: "postgresql://localhost/geofields_guard_test?host=/workspace/mc-forge-notes/pg" },
  "host= socket query param allowed"
);
expectAllow({ PGHOST: "/workspace/mc-forge-notes/pg", DATABASE_URL: "postgresql:///geofields_guard_test" }, "PGHOST socket allowed");

// Explicit QA allowlist passes; a different remote host still fails.
expectAllow(
  {
    DATABASE_URL: "postgresql://forgeqa@qa-db.internal.example:5432/geofields_qa",
    [QA_DB_HOSTS_ENV]: "qa-db.internal.example,other-qa.internal.example"
  },
  "allowlisted host allowed"
);
expectRefuse(
  {
    DATABASE_URL: remoteUrl,
    [QA_DB_HOSTS_ENV]: "qa-db.internal.example"
  },
  "DATABASE_URL is not a local or allowlisted QA database host",
  "host not on allowlist refused"
);

// A local DATABASE_URL does not excuse a remote UNPOOLED URL.
expectRefuse(
  { DATABASE_URL: localUrl, DATABASE_URL_UNPOOLED: remoteUrl },
  "DATABASE_URL_UNPOOLED is not a local or allowlisted QA database host",
  "mixed local+remote UNPOOLED refused"
);

// Remote PGHOST is refused.
expectRefuse(
  { PGHOST: remoteHost, DATABASE_URL: localUrl },
  "PGHOST is not a local or allowlisted QA database host",
  "remote PGHOST refused"
);

// CLI entry: refuse a remote URL and keep secrets out of stderr.
const cli = spawnSync(
  process.execPath,
  ["--import", "tsx", resolve("scripts/lib/assert-local-db.ts")],
  {
    env: { PATH: process.env.PATH, NODE_ENV: "test", DATABASE_URL: remoteUrl },
    encoding: "utf8"
  }
);
assert.notEqual(cli.status, 0, "CLI should exit non-zero for a remote host");
const cliOut = `${cli.stdout ?? ""}${cli.stderr ?? ""}`;
assert.match(cliOut, /DATABASE_URL is not a local or allowlisted QA database host/);
for (const fragment of secretFragments) {
  assert.equal(cliOut.includes(fragment), false, `CLI output leaked ${JSON.stringify(fragment)}`);
}
passed += 1;

// CLI entry: local URL exits 0.
const cliOk = spawnSync(
  process.execPath,
  ["--import", "tsx", resolve("scripts/lib/assert-local-db.ts")],
  {
    env: { PATH: process.env.PATH, NODE_ENV: "test", DATABASE_URL: localUrl },
    encoding: "utf8"
  }
);
assert.equal(cliOk.status, 0, `CLI should allow a local URL (exit ${cliOk.status}): ${cliOk.stderr}`);
passed += 1;

// F-DBG1: every script that seeds runs the guard FIRST. db:doctor prints the masked URL (with the hostname), so it must never run before a remote target is refused.
{
  const scripts = (JSON.parse(readFileSync(resolve("package.json"), "utf8")) as { scripts: Record<string, string> }).scripts;
  const steps = (name: string) => scripts[name].split("&&").map((step) => step.trim());
  const guardIdx = (name: string) => steps(name).findIndex((step) => /assert:local-db/.test(step));
  const doctorIdx = (name: string) => steps(name).findIndex((step) => /db:doctor/.test(step));
  assert.equal(guardIdx("predb:seed"), 0, "predb:seed runs assert:local-db as its first step");
  assert.ok(doctorIdx("predb:seed") > guardIdx("predb:seed"), "predb:seed runs db:doctor only after the guard");
  assert.ok(guardIdx("db:seed") >= 0, "db:seed keeps its own guard");
  passed += 1;
}

// Preview seed exception (Dec 6): the Vercel Preview build runs the seed with NODE_ENV=production and VERCEL set, which the guard always refuses.
// assertLocalDbOrPreview allows exactly one extra case and otherwise behaves like assertLocalDb. Only the literal example host is used here.
{
  const previewHost = "ep-fake-preview-00000000.example.neon.tech";
  const previewPooler = "ep-fake-preview-00000000-pooler.example.neon.tech";
  const prodHost = "ep-fake-prod-00000000.example.neon.tech";
  const otherHost = "ep-fake-other-00000000.example.neon.tech";
  const urlFor = (host: string, query = "") => `postgresql://pv_user:pv_secret_S3cret@${host}:5432/neondb${query}`;
  const previewEnv: Record<string, string | undefined> = {
    NODE_ENV: "production",
    VERCEL: "1",
    VERCEL_ENV: "preview",
    GEOFIELDS_PREVIEW_DB_HOST: previewHost,
    GEOFIELDS_PROD_DB_HOSTS: prodHost,
    DATABASE_URL: urlFor(previewHost),
    DATABASE_URL_UNPOOLED: urlFor(previewHost),
    POSTGRES_URL: urlFor(previewPooler),
    PGHOST: previewPooler
  };
  const previewSecrets = ["pv_user", "pv_secret_S3cret", previewHost, previewPooler, prodHost, otherHost];

  // The one allow case: the build environment as Vercel sets it for a Preview on the Preview database.
  assert.doesNotThrow(() => assertLocalDbOrPreview(previewEnv), "preview build on the preview host is allowed");
  assert.doesNotThrow(
    () => assertLocalDbOrPreview({ ...previewEnv, DATABASE_URL: urlFor(previewPooler), GEOFIELDS_PREVIEW_DB_HOST: previewPooler }),
    "the -pooler alias of the preview host is the same host"
  );
  passed += 1;

  // Every other case: same refusal as assertLocalDb (same class, same message, no host or credential in it).
  const expectSameRefusal = (env: Record<string, string | undefined>, label: string) => {
    let expected: unknown;
    try {
      assertLocalDb(env);
    } catch (caught) {
      expected = caught;
    }
    assert.ok(expected instanceof LocalDbGuardError, `${label}: assertLocalDb itself refuses this environment`);
    let actual: unknown;
    try {
      assertLocalDbOrPreview(env);
    } catch (caught) {
      actual = caught;
    }
    assert.ok(actual instanceof LocalDbGuardError, `${label}: assertLocalDbOrPreview must refuse`);
    assert.equal((actual as LocalDbGuardError).message, (expected as LocalDbGuardError).message, `${label}: same message as assertLocalDb`);
    for (const fragment of previewSecrets) {
      assert.equal((actual as LocalDbGuardError).message.includes(fragment), false, `${label}: message leaked ${JSON.stringify(fragment)}`);
    }
    passed += 1;
  };

  expectSameRefusal({ ...previewEnv, VERCEL_ENV: "production" }, "VERCEL_ENV=production refused");
  expectSameRefusal({ ...previewEnv, VERCEL_ENV: undefined }, "VERCEL_ENV unset refused");
  expectSameRefusal({ ...previewEnv, VERCEL_ENV: "development" }, "VERCEL_ENV=development refused");
  expectSameRefusal({ ...previewEnv, VERCEL_ENV: "Preview" }, "VERCEL_ENV must be exactly preview");
  expectSameRefusal({ ...previewEnv, VERCEL_ENV: " preview" }, "VERCEL_ENV with a space is not preview");
  expectSameRefusal({ ...previewEnv, GEOFIELDS_PREVIEW_DB_HOST: undefined }, "preview host missing refused");
  expectSameRefusal({ ...previewEnv, GEOFIELDS_PREVIEW_DB_HOST: "" }, "preview host empty refused");
  expectSameRefusal({ ...previewEnv, GEOFIELDS_PREVIEW_DB_HOST: "   " }, "preview host blank refused");
  expectSameRefusal({ ...previewEnv, GEOFIELDS_PREVIEW_DB_HOST: otherHost }, "host mismatch refused");
  expectSameRefusal({ ...previewEnv, GEOFIELDS_PROD_DB_HOSTS: undefined }, "prod host list missing refused (fail closed)");
  expectSameRefusal({ ...previewEnv, GEOFIELDS_PROD_DB_HOSTS: "" }, "prod host list empty refused (fail closed)");
  expectSameRefusal(
    { ...previewEnv, GEOFIELDS_PROD_DB_HOSTS: `${prodHost}, ${previewHost}` },
    "target host listed as prod refused"
  );
  expectSameRefusal(
    { ...previewEnv, GEOFIELDS_PROD_DB_HOSTS: previewPooler },
    "the pooler alias of a prod-listed host is prod too"
  );
  expectSameRefusal(
    {
      ...previewEnv,
      GEOFIELDS_PREVIEW_DB_HOST: prodHost,
      GEOFIELDS_PROD_DB_HOSTS: prodHost,
      DATABASE_URL: urlFor(prodHost),
      DATABASE_URL_UNPOOLED: urlFor(prodHost),
      POSTGRES_URL: undefined,
      PGHOST: prodHost
    },
    "prod host named as the preview host refused"
  );
  expectSameRefusal({ ...previewEnv, DATABASE_URL_UNPOOLED: urlFor(prodHost) }, "unpooled URL on a prod host refused");
  expectSameRefusal({ ...previewEnv, DATABASE_URL_UNPOOLED: urlFor(otherHost) }, "unpooled URL on another host refused");
  expectSameRefusal({ ...previewEnv, PGHOST: otherHost }, "PGHOST on another host refused");
  expectSameRefusal({ ...previewEnv, POSTGRES_URL: urlFor(otherHost) }, "POSTGRES_URL on another host refused");
  expectSameRefusal({ ...previewEnv, DATABASE_URL: undefined }, "no DATABASE_URL refused");
  expectSameRefusal({ ...previewEnv, PGSERVICE: "geofields" }, "PGSERVICE refused");
  expectSameRefusal({ ...previewEnv, DATABASE_URL: urlFor(previewHost, `?host=${otherHost}`) }, "?host= override refused");
  expectSameRefusal({ ...previewEnv, DATABASE_URL: urlFor(`${previewHost},${otherHost}`) }, "multi-host URL refused");
  expectSameRefusal({ ...previewEnv, DATABASE_URL: "not a url" }, "unparseable URL refused");
  expectSameRefusal(
    { ...previewEnv, GEOFIELDS_PROD_NEON_PROJECT_ID: "proj-abc", NEON_PROJECT_ID: "proj-abc" },
    "the production Neon project id refused"
  );
  // A non-preview build on a remote host is refused exactly as before, whatever the preview variables say.
  expectSameRefusal({ NODE_ENV: "production", DATABASE_URL: urlFor(previewHost), GEOFIELDS_PREVIEW_DB_HOST: previewHost, GEOFIELDS_PROD_DB_HOSTS: prodHost }, "no VERCEL_ENV at all refused");
  // And the plain local-guard behaviour is unchanged for a local URL.
  assert.doesNotThrow(() => assertLocalDbOrPreview({ NODE_ENV: "test", DATABASE_URL: localUrl }), "local URL still allowed");
  assert.throws(() => assertLocalDbOrPreview({ NODE_ENV: "production", DATABASE_URL: localUrl }), LocalDbGuardError, "NODE_ENV=production still refused");
  passed += 2;

  // The seed (and nothing else) uses the preview-aware entry point, and it still runs before any other statement of the seed.
  const seedSource = readFileSync(resolve("prisma/seed.ts"), "utf8");
  assert.match(seedSource, /import \{ assertLocalDbOrPreview \} from "\.\.\/scripts\/lib\/assert-local-db";/, "seed imports assertLocalDbOrPreview");
  assert.match(seedSource, /^assertLocalDbOrPreview\(\);$/m, "seed calls assertLocalDbOrPreview at top level");
  assert.doesNotMatch(seedSource, /\bassertLocalDb\(/, "seed no longer calls the strict guard directly");
  assert.ok(seedSource.indexOf("assertLocalDbOrPreview();") < seedSource.indexOf("new PrismaClient()"), "guard runs before the client is created");
  passed += 1;
}

console.log(`assert-local-db passed: ${passed} checks`);
