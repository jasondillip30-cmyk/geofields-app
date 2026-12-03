// Sentinel security-checklist audit, Batch B #2: in production a session secret under 32 bytes is refused (requests
// fail closed and the server does not boot); development keeps its fallback. Synthetic values only; the error never
// contains the secret. No database.
import assert from "node:assert/strict";

import { register } from "../src/instrumentation";
import { AuthConfigurationError, resolveAuthSecretValue } from "../src/lib/auth/secret";

const env = process.env as Record<string, string | undefined>;

function withEnv(values: Record<string, string | undefined>, fn: () => void) {
  const saved = Object.fromEntries(Object.keys(values).map((k) => [k, env[k]]));
  Object.assign(env, values);
  for (const [k, v] of Object.entries(values)) if (v === undefined) delete env[k];
  try { fn(); } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete env[k]; else env[k] = v; }
  }
}

async function main() {
  const short = "s".repeat(31);
  const refuses = (values: Record<string, string | undefined>) => withEnv(values, () => {
    assert.throws(() => resolveAuthSecretValue(), (error: unknown) => {
      assert.ok(error instanceof AuthConfigurationError);
      assert.ok(!(error as Error).message.includes(values.AUTH_SECRET ?? values.SESSION_SECRET ?? "\u0000"), "message never contains the secret");
      return true;
    });
  });
  refuses({ NODE_ENV: "production", AUTH_SECRET: short, SESSION_SECRET: undefined });
  refuses({ NODE_ENV: "production", AUTH_SECRET: undefined, SESSION_SECRET: short });
  refuses({ NODE_ENV: "production", AUTH_SECRET: `  ${short}  `, SESSION_SECRET: undefined });
  refuses({ NODE_ENV: "production", AUTH_SECRET: undefined, SESSION_SECRET: undefined });
  withEnv({ NODE_ENV: "production", AUTH_SECRET: "k".repeat(32), SESSION_SECRET: undefined }, () => assert.equal(resolveAuthSecretValue(), "k".repeat(32)));
  withEnv({ NODE_ENV: "production", AUTH_SECRET: "\u20ac".repeat(11), SESSION_SECRET: undefined }, () => assert.equal(resolveAuthSecretValue().length, 11, "33 UTF-8 bytes"));
  withEnv({ NODE_ENV: "development", AUTH_SECRET: short, SESSION_SECRET: undefined }, () => assert.equal(resolveAuthSecretValue(), short, "development is not blocked"));
  withEnv({ NODE_ENV: "development", AUTH_SECRET: undefined, SESSION_SECRET: undefined }, () => assert.ok(resolveAuthSecretValue().length > 0));

  // Boot: register() refuses in production with a short secret and passes with a long one.
  const saved = { NODE_ENV: env.NODE_ENV, AUTH_SECRET: env.AUTH_SECRET, NEXT_RUNTIME: env.NEXT_RUNTIME };
  try {
    Object.assign(env, { NODE_ENV: "production", AUTH_SECRET: short, NEXT_RUNTIME: "nodejs" });
    await assert.rejects(register(), AuthConfigurationError);
    env.AUTH_SECRET = "k".repeat(48);
    await register();
  } finally {
    for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete env[k]; else env[k] = v; }
  }
  console.log("auth secret strength passed: production refuses a secret under 32 bytes (requests and boot); development unchanged");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
