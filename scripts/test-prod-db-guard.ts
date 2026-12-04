import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

import {
  assertCliNotOnProdDatabase,
  assertPreviewNotOnProdDatabase,
  hostFingerprint,
  isListedProdDbHost,
  maskHost,
  readProdDbHosts,
  scrubHosts,
  sha256Hex
} from "../src/lib/prod-db-guard";
import { assertBackfillTarget } from "./lib/backfill-cli";

const PROD_HOST = "ep-fake-alpha-00000000.c-5.us-east-1.aws.neon.tech";
const PROD_POOLER = "ep-fake-alpha-00000000-pooler.c-5.us-east-1.aws.neon.tech";
const OTHER_HOST = "ep-fake-delta-33333333.c-5.us-east-1.aws.neon.tech";
const PREVIEW_HOST = "ep-fake-bravo-11111111.c-5.us-east-1.aws.neon.tech";
const PREVIEW_POOLER = "ep-fake-bravo-11111111-pooler.c-5.us-east-1.aws.neon.tech";
const PREVIEW = { GEOFIELDS_PREVIEW_DB_HOST: PREVIEW_HOST };
const LIST = { GEOFIELDS_PROD_DB_HOSTS: `${PROD_HOST},${PROD_POOLER}` };
const url = (host: string, database = "geofields_preview") => `postgresql://u:p@${host}/${database}`;

function refuses(env: Record<string, string | undefined>, pattern: RegExp, fn = assertPreviewNotOnProdDatabase) {
  assert.throws(() => fn(env), pattern);
}

function allows(env: Record<string, string | undefined>, fn = assertPreviewNotOnProdDatabase) {
  assert.doesNotThrow(() => fn(env));
}

// preview + listed production host throws; preview + any other host starts
refuses(
  { VERCEL_ENV: "preview", DATABASE_URL: url(PROD_HOST), ...LIST, ...PREVIEW },
  /production database host/
);
refuses(
  { VERCEL_ENV: "development", DATABASE_URL: url(PROD_HOST), ...LIST },
  /production database host/
);
allows({ VERCEL_ENV: "preview", DATABASE_URL: url(PREVIEW_HOST), ...LIST, ...PREVIEW });

// unpooled URL is checked even when the pooled URL is not listed
refuses(
  {
    VERCEL_ENV: "preview",
    DATABASE_URL: url(OTHER_HOST),
    DATABASE_URL_UNPOOLED: url(PROD_HOST),
    ...LIST
  },
  /production database host/
);

// Neon -pooler alias of a listed direct host is also refused
assert.equal(isListedProdDbHost(PROD_POOLER, [PROD_HOST]), true);
refuses(
  { VERCEL_ENV: "preview", DATABASE_URL: url(PROD_POOLER), GEOFIELDS_PROD_DB_HOSTS: PROD_HOST },
  /production database host/
);

// Fail closed: preview or development with no allow-list
refuses({ VERCEL_ENV: "preview", DATABASE_URL: url(OTHER_HOST) }, /Fail closed/);
refuses({ VERCEL_ENV: "development", DATABASE_URL: url(OTHER_HOST), GEOFIELDS_PROD_DB_HOSTS: "  " }, /Fail closed/);
refuses({ VERCEL_ENV: "preview", GEOFIELDS_PROD_DB_HOSTS: PROD_HOST }, /no database host is set/);

// ---- Positive match (GEOFIELDS_PREVIEW_DB_HOST) ----
// Preview needs the expected host named: fail closed when it is missing, even for an unlisted host.
refuses({ VERCEL_ENV: "preview", DATABASE_URL: url(PREVIEW_HOST), ...LIST }, /GEOFIELDS_PREVIEW_DB_HOST is not set/);
refuses({ VERCEL_ENV: "preview", DATABASE_URL: url(PREVIEW_HOST), ...LIST, GEOFIELDS_PREVIEW_DB_HOST: "  " }, /GEOFIELDS_PREVIEW_DB_HOST is not set/);
// Development only enforces it when it is set
allows({ VERCEL_ENV: "development", DATABASE_URL: url(OTHER_HOST), ...LIST });
refuses({ VERCEL_ENV: "development", DATABASE_URL: url(OTHER_HOST), ...LIST, ...PREVIEW }, /does not match the expected Preview/);
// A host that is neither listed as production nor the expected preview host is refused (the deny-list gap)
refuses({ VERCEL_ENV: "preview", DATABASE_URL: url(OTHER_HOST), ...LIST, ...PREVIEW }, /does not match the expected Preview/);
// A production endpoint missing from a mistyped list is refused too
refuses({ VERCEL_ENV: "preview", DATABASE_URL: url(PROD_HOST), GEOFIELDS_PROD_DB_HOSTS: "ep-fake-typo-99999999.c-5.us-east-1.aws.neon.tech", ...PREVIEW }, /does not match the expected Preview/);
// Pooled and unpooled aliases of the expected host both pass
allows({ VERCEL_ENV: "preview", DATABASE_URL: url(PREVIEW_POOLER), DATABASE_URL_UNPOOLED: url(PREVIEW_HOST), ...LIST, ...PREVIEW });
// Every URL variable must match, not only DATABASE_URL
for (const key of ["DATABASE_URL_UNPOOLED", "POSTGRES_URL", "POSTGRES_PRISMA_URL", "POSTGRES_URL_NON_POOLING"]) {
  refuses({ VERCEL_ENV: "preview", DATABASE_URL: url(PREVIEW_HOST), [key]: url(OTHER_HOST), ...LIST, ...PREVIEW }, /does not match the expected Preview/);
}
// PGHOST* and POSTGRES_HOST are checked, for the listed-host deny-list and the positive match
for (const key of ["PGHOST", "PGHOST_UNPOOLED", "POSTGRES_HOST"]) {
  refuses({ VERCEL_ENV: "preview", DATABASE_URL: url(PREVIEW_HOST), [key]: PROD_HOST, ...LIST, ...PREVIEW }, /production database host/);
  refuses({ VERCEL_ENV: "preview", DATABASE_URL: url(PREVIEW_HOST), [key]: OTHER_HOST, ...LIST, ...PREVIEW }, /does not match the expected Preview/);
  allows({ VERCEL_ENV: "preview", DATABASE_URL: url(PREVIEW_HOST), [key]: PREVIEW_POOLER, ...LIST, ...PREVIEW });
}
refuses({ VERCEL_ENV: "preview", PGHOST: PROD_HOST, ...LIST, ...PREVIEW }, /production database host/);
// A local host is not a free pass on preview once the expected host is required
refuses({ VERCEL_ENV: "preview", DATABASE_URL: url("127.0.0.1"), ...LIST, ...PREVIEW }, /does not match the expected Preview/);
// The expected host must not itself be a listed production host
refuses({ VERCEL_ENV: "preview", DATABASE_URL: url(PREVIEW_HOST), ...LIST, GEOFIELDS_PREVIEW_DB_HOST: PROD_POOLER }, /names a production database host/);
// Production Neon project id
refuses({ VERCEL_ENV: "preview", DATABASE_URL: url(PREVIEW_HOST), ...LIST, ...PREVIEW, GEOFIELDS_PROD_NEON_PROJECT_ID: "fake-project-1", NEON_PROJECT_ID: "fake-project-1" }, /production Neon project/);
allows({ VERCEL_ENV: "preview", DATABASE_URL: url(PREVIEW_HOST), ...LIST, ...PREVIEW, GEOFIELDS_PROD_NEON_PROJECT_ID: "fake-project-1", NEON_PROJECT_ID: "fake-project-2" });
assert.throws(
  () => assertCliNotOnProdDatabase({ DATABASE_URL: url(OTHER_HOST), ...LIST, GEOFIELDS_PROD_NEON_PROJECT_ID: "fake-project-1", NEON_PROJECT_ID: "fake-project-1" }),
  (error: Error) => /production Neon project/.test(error.message) && !error.message.includes("fake-project-1")
);
// Production builds and local builds ignore the positive match
allows({ VERCEL_ENV: "production", DATABASE_URL: url(PROD_HOST), ...LIST, ...PREVIEW });
allows({ DATABASE_URL: url(OTHER_HOST), ...LIST, ...PREVIEW });

// ---- Masking: no refusal message carries a full host, a URL or the project id ----
const maskCases: Array<[Record<string, string | undefined>, (env: Record<string, string | undefined>) => void]> = [
  [{ VERCEL_ENV: "preview", DATABASE_URL: url(PROD_HOST), ...LIST, ...PREVIEW }, assertPreviewNotOnProdDatabase],
  [{ VERCEL_ENV: "preview", PGHOST: PROD_POOLER, ...LIST, ...PREVIEW }, assertPreviewNotOnProdDatabase],
  [{ VERCEL_ENV: "preview", DATABASE_URL: url(OTHER_HOST), ...LIST, ...PREVIEW }, assertPreviewNotOnProdDatabase],
  [{ VERCEL_ENV: "preview", DATABASE_URL: url(PREVIEW_HOST), ...LIST, GEOFIELDS_PREVIEW_DB_HOST: PROD_HOST }, assertPreviewNotOnProdDatabase],
  [{ DATABASE_URL: url(PROD_HOST), ...LIST }, assertCliNotOnProdDatabase]
];
for (const [env, fn] of maskCases) {
  assert.throws(
    () => fn(env),
    (error: Error) => {
      for (const host of [PROD_HOST, PROD_POOLER, PREVIEW_HOST, OTHER_HOST]) assert.equal(error.message.includes(host), false, "full host in message");
      assert.doesNotMatch(error.message, /postgres(ql)?:\/\/|u:p@/);
      assert.match(error.message, /fingerprint [0-9a-f]{12}/);
      return true;
    }
  );
}
assert.equal(maskHost(PROD_HOST), "ep-fak…neon.tech");
assert.match(hostFingerprint(PROD_HOST), /^[0-9a-f]{12}$/);
// The dependency-free SHA-256 equals node:crypto (and so `sha256sum`), including multi-block and non-ASCII input
for (const text of ["", "abc", PROD_HOST, "x".repeat(55), "x".repeat(56), "x".repeat(64), "x".repeat(1000), "héllo ✓"]) {
  assert.equal(sha256Hex(text), createHash("sha256").update(text).digest("hex"), `sha256 of length ${text.length}`);
}
assert.equal(hostFingerprint(`  ${PROD_HOST.toUpperCase()} `), createHash("sha256").update(PROD_HOST).digest("hex").slice(0, 12));

// scrubHosts masks every host variable (URLs, PGHOST*, the list, the expected host) and any URL
{
  const env = { DATABASE_URL: url(PREVIEW_POOLER), POSTGRES_URL: url(OTHER_HOST), PGHOST: PROD_HOST, POSTGRES_HOST: PROD_POOLER, ...LIST, ...PREVIEW };
  const text = `failed ${url(PREVIEW_HOST)} at ${PREVIEW_POOLER} ${OTHER_HOST} ${PROD_HOST} ${PROD_POOLER} ${PREVIEW_HOST}`;
  const scrubbed = scrubHosts(text, env);
  for (const host of [PROD_HOST, PROD_POOLER, PREVIEW_HOST, PREVIEW_POOLER, OTHER_HOST]) assert.equal(scrubbed.includes(host), false, "host scrubbed");
  assert.doesNotMatch(scrubbed, /postgres(ql)?:\/\/|u:p@/);
  assert.equal(scrubHosts("nothing here", {}), "nothing here");
}

// The guard script prints only masked hosts and exits 1
{
  const run = (env: Record<string, string>, args: string[] = []) =>
    spawnSync("node", ["--import", "tsx", "scripts/assert-prod-db-guard.ts", ...args], {
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env } as unknown as NodeJS.ProcessEnv,
      encoding: "utf8"
    });
  const bad = run({ VERCEL_ENV: "preview", DATABASE_URL: url(OTHER_HOST), PGHOST: PROD_HOST, ...LIST, ...PREVIEW });
  assert.equal(bad.status, 1);
  const output = bad.stdout + bad.stderr;
  for (const host of [PROD_HOST, PROD_POOLER, PREVIEW_HOST, OTHER_HOST]) assert.equal(output.includes(host), false, "script output has no full host");
  assert.doesNotMatch(output, /postgres(ql)?:\/\/|u:p@/);
  assert.match(output, /production database host/);
  // The legacy usage backfill (rewrites rows) refuses production before connecting, without printing hosts.
  const backfill = (env: Record<string, string>) =>
    spawnSync("node", ["--import", "tsx", "scripts/backfill-legacy-usage-linkage.ts"], {
      env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "", ...env } as unknown as NodeJS.ProcessEnv,
      encoding: "utf8", timeout: 60_000
    });
  for (const [env, pattern] of [
    [{ DATABASE_URL: url(PROD_HOST), ...LIST }, /production database host/],
    [{ DATABASE_URL: url(OTHER_HOST), PGHOST: PROD_POOLER, ...LIST }, /production database host/],
    [{ DATABASE_URL: url(OTHER_HOST) }, /GEOFIELDS_PROD_DB_HOSTS is not set/],
    [{ DATABASE_URL: "postgresql://u:p@127.0.0.1:1/geofields_qa", VERCEL_ENV: "production" }, /production environment/]
  ] as const) {
    const refused = backfill(env);
    const output = refused.stdout + refused.stderr;
    assert.equal(refused.status, 1, output);
    assert.match(output, pattern);
    assert.doesNotMatch(output, /"ok": true|scanned/, "refused before touching the database");
    for (const host of [PROD_HOST, PROD_POOLER, OTHER_HOST]) assert.equal(output.includes(host), false, "backfill output has no full host");
    assert.doesNotMatch(output, /postgres(ql)?:\/\/|u:p@/);
  }
  const notSet = run({ VERCEL_ENV: "preview", DATABASE_URL: url(PREVIEW_HOST), ...LIST });
  assert.equal(notSet.status, 1);
  assert.match(notSet.stderr, /GEOFIELDS_PREVIEW_DB_HOST is not set/);
  const good = run({ VERCEL_ENV: "preview", DATABASE_URL: url(PREVIEW_POOLER), PGHOST: PREVIEW_HOST, ...LIST, ...PREVIEW });
  assert.equal(good.status, 0, good.stderr);
  const production = run({ VERCEL_ENV: "production", DATABASE_URL: url(PROD_HOST), ...LIST });
  assert.equal(production.status, 0, production.stderr);
}

// Production must still start, including on a listed host
allows({ VERCEL_ENV: "production", DATABASE_URL: url(PROD_HOST), ...LIST });
allows({ VERCEL_ENV: "production", DATABASE_URL: url(PROD_HOST) });

// Local builds (no VERCEL_ENV) are not blocked by the preview guard
allows({ DATABASE_URL: url(PROD_HOST) });
allows({ DATABASE_URL: url(PROD_HOST), ...LIST });

// CLI migrate/seed: local is allowed without a list; remote fails closed; listed hosts always refused
allows({ DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/geofields_qa" }, assertCliNotOnProdDatabase);
refuses({ DATABASE_URL: url(OTHER_HOST) }, /Fail closed/, assertCliNotOnProdDatabase);
refuses({ DATABASE_URL: url(PROD_HOST), ...LIST }, /production database host/, assertCliNotOnProdDatabase);
allows({ DATABASE_URL: url(OTHER_HOST), ...LIST }, assertCliNotOnProdDatabase);

assert.deepEqual(readProdDbHosts({ GEOFIELDS_PROD_DB_HOSTS: ` ${PROD_HOST} \n ${PROD_POOLER} ` }), [
  PROD_HOST,
  PROD_POOLER
]);

// ---- F2 (Scout, Sentinel): the host a connection string names in front of the path must be the host the client connects to ----
// A `host` / `hostaddr` (and `socket` / `service`) query parameter would replace it, so any such parameter is refused: any value, any case or
// percent-encoding of the name, repeated or not, on every URL variable. Multi-host and encoded-host forms are refused too.
{
  const REFUSE = /Database guard refused: a connection string uses the "(host|hostaddr|socket|service)" query parameter/;
  const names = ["host", "hostaddr", "Host", "HOST", "HostAddr", "HOSTADDR", "hOsTaDdR", "%68ost", "%48OST", "host ", "socket", "Service"];
  const bases = ["127.0.0.1", "localhost", "[::1]", OTHER_HOST, PREVIEW_HOST];
  const targets = [PROD_HOST, PROD_POOLER, OTHER_HOST, "127.0.0.1", "/var/run/postgresql", "10.0.0.5"];
  const runners: Array<[string, (env: Record<string, string | undefined>) => void]> = [
    ["cli", (env) => assertCliNotOnProdDatabase(env)],
    ["preview", (env) => assertPreviewNotOnProdDatabase({ VERCEL_ENV: "preview", ...PREVIEW, ...env })],
    ["development", (env) => assertPreviewNotOnProdDatabase({ VERCEL_ENV: "development", ...env })]
  ];
  for (const name of names) {
    for (const base of bases) {
      for (const target of targets) {
        for (const key of ["DATABASE_URL", "DATABASE_URL_UNPOOLED", "POSTGRES_URL"]) {
          const env = { DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/d", [key]: `postgresql://u:p@${base}/d?${name}=${encodeURIComponent(target)}`, ...LIST };
          for (const [label, run] of runners) {
            assert.throws(() => run(env), (e: Error) => REFUSE.test(e.message) && !e.message.includes(target) && !e.message.includes(base), `${label} ${key} ?${name}= on ${base} -> ${target}`);
          }
        }
      }
    }
  }
  // Same without the prod list (the old bypass worked whenever the target looked local), and with the value unencoded.
  refuses({ DATABASE_URL: `postgresql://u:p@127.0.0.1:5432/d?host=${PROD_HOST}` }, REFUSE, assertCliNotOnProdDatabase);
  refuses({ DATABASE_URL: `postgresql://u:p@localhost/d?hostaddr=203.0.113.9`, ...LIST }, REFUSE, assertCliNotOnProdDatabase);
  // Repeated, mixed, and after other parameters.
  for (const query of [
    `host=${OTHER_HOST}&host=${PROD_HOST}`, `host=${PROD_HOST}&host=${OTHER_HOST}`, `Host=${PROD_HOST}&hostaddr=127.0.0.1`,
    `sslmode=require&channel_binding=require&HOST=${PROD_POOLER}`, `host=&sslmode=require`, `host`, `hostaddr=${PROD_HOST}&HOSTADDR=127.0.0.1`
  ]) {
    refuses({ DATABASE_URL: `postgresql://u:p@127.0.0.1/d?${query}`, ...LIST }, REFUSE, assertCliNotOnProdDatabase);
    refuses({ VERCEL_ENV: "preview", DATABASE_URL: `postgresql://u:p@${PREVIEW_HOST}/d?${query}`, ...LIST, ...PREVIEW }, REFUSE);
  }
  // Multi-host and encoded-host URLs.
  for (const bad of [
    `postgresql://u:p@${PROD_HOST},${OTHER_HOST}/d`, `postgresql://u:p@127.0.0.1,${PROD_HOST}/d`, `postgresql://u:p@${PROD_HOST}:5432,${OTHER_HOST}:5432/d`,
    `postgresql://u:p@127.0.0.1:5432,127.0.0.2:5432/d`, `postgresql://u:p@%65p-fake-alpha-00000000.c-5.us-east-1.aws.neon.tech/d`
  ]) {
    assert.throws(() => assertCliNotOnProdDatabase({ DATABASE_URL: bad, ...LIST }), (e: Error) => /Database guard refused/.test(e.message) && !e.message.includes("fake-alpha"), bad);
    assert.throws(() => assertPreviewNotOnProdDatabase({ VERCEL_ENV: "preview", DATABASE_URL: bad, ...LIST, ...PREVIEW }), /Database guard refused/, bad);
  }
  // Ordinary parameters still work: nothing legitimate is refused.
  allows({ DATABASE_URL: "postgresql://u:p@127.0.0.1:5432/d?sslmode=require&channel_binding=require&connect_timeout=5&pgbouncer=true&schema=public&hostname=x" }, assertCliNotOnProdDatabase);
  allows({ VERCEL_ENV: "preview", DATABASE_URL: `${url(PREVIEW_POOLER)}?sslmode=require&channel_binding=require`, ...LIST, ...PREVIEW });
  refuses({ VERCEL_ENV: "preview", DATABASE_URL: `${url(PROD_POOLER)}?sslmode=require`, ...LIST, ...PREVIEW }, /production database host/);
  // The other guards that read targets (backfill and contract runners) go through the same parser, with and without --allow-production.
  for (const allowProduction of [false, true]) {
    assert.throws(
      () => assertBackfillTarget({ DATABASE_URL: `postgresql://u:p@127.0.0.1:5432/d?host=${PROD_HOST}`, ...LIST }, { preflight: false, allowProduction, verifyActiveStaff: false }),
      REFUSE
    );
  }
  // A refused value is still masked in anything that prints.
  const scrubbed = scrubHosts(`failed to reach ${PROD_HOST}`, { DATABASE_URL: `postgresql://u:p@127.0.0.1/d?host=${PROD_HOST}` });
  assert.ok(!scrubbed.includes(PROD_HOST), "a ?host= value is masked by scrubHosts");
}

// Fix batch (Dec 4): a CLI needs DATABASE_URL itself in the process environment. A value that lives only in .env is invisible to this guard while Prisma
// still reads it, and another URL variable (POSTGRES_URL, DATABASE_URL_UNPOOLED) must not stand in for it.
{
  const LOCAL_URL = "postgresql://u:p@127.0.0.1:5432/geofields_qa";
  for (const env of [{ POSTGRES_URL: LOCAL_URL }, { DATABASE_URL_UNPOOLED: LOCAL_URL }, { DATABASE_URL: "   ", POSTGRES_URL: LOCAL_URL }, { PGHOST: "127.0.0.1" }]) {
    refuses(env, /DATABASE_URL is not set in the process environment/, assertCliNotOnProdDatabase);
    for (const allowProduction of [false, true]) {
      assert.throws(() => assertBackfillTarget(env, { preflight: false, allowProduction, verifyActiveStaff: false }), /DATABASE_URL is not set in the process environment/, JSON.stringify(Object.keys(env)));
    }
  }
  allows({ DATABASE_URL: LOCAL_URL, POSTGRES_URL: LOCAL_URL }, assertCliNotOnProdDatabase);
  // scrubHosts: the override parameter names and the host text are matched whatever their case.
  const mixed = PROD_HOST.toUpperCase();
  for (const query of [`Host=${PROD_HOST}`, `HOSTADDR=${PROD_HOST}`, `hOsT=${mixed}`]) {
    const out = scrubHosts(`failed to reach ${PROD_HOST} and ${mixed}`, { DATABASE_URL: `postgresql://u:p@127.0.0.1/d?${query}` });
    assert.ok(!out.toLowerCase().includes(PROD_HOST.toLowerCase()), `?${query.split("=")[0]}= value and its upper-case spelling are masked`);
  }
  assert.ok(!scrubHosts(`reach ${PROD_HOST.toUpperCase()}`, { DATABASE_URL: url(PROD_HOST) }).includes(PROD_HOST.toUpperCase()), "an upper-case spelling of a listed host is masked");
}

console.log("Prod database host guard checks passed.");
