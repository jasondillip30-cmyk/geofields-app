import assert from "node:assert/strict";

import {
  assertCliNotOnProdDatabase,
  assertPreviewNotOnProdDatabase,
  isListedProdDbHost,
  readProdDbHosts
} from "../src/lib/prod-db-guard";

const PROD_HOST = "ep-fake-alpha-00000000.c-5.us-east-1.aws.neon.tech";
const PROD_POOLER = "ep-fake-alpha-00000000-pooler.c-5.us-east-1.aws.neon.tech";
const OTHER_HOST = "ep-fake-bravo-11111111.c-5.us-east-1.aws.neon.tech";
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
  { VERCEL_ENV: "preview", DATABASE_URL: url(PROD_HOST), ...LIST },
  /production database host/
);
refuses(
  { VERCEL_ENV: "development", DATABASE_URL: url(PROD_HOST), ...LIST },
  /production database host/
);
allows({ VERCEL_ENV: "preview", DATABASE_URL: url(OTHER_HOST), ...LIST });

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

console.log("Prod database host guard checks passed.");
