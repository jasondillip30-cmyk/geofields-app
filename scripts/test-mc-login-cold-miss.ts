// Sentinel P2 F2: the first failed sign-in after a cold start must not take measurably longer (or shorter)
// than later ones; the dummy hash is a constant, not built on first use. Fresh process, no database query
// (a malformed company code fails before any lookup). Before the fix the first miss was about 2x the median.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

import { POST as login } from "../src/app/api/auth/login/route";

async function miss() {
  const t = performance.now();
  const res = await login(new Request("http://localhost/api/auth/login", {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ companyCode: "x", email: "cold@example.invalid", password: "synthetic-wrong" })
  }));
  assert.equal(res.status, 401);
  await res.text();
  return performance.now() - t;
}

async function main() {
  // Deterministic part: no bcrypt hash is computed on any miss (only compares).
  const bcrypt = createRequire(__filename)("bcryptjs") as Record<string, unknown>;
  let hashes = 0;
  for (const name of ["hash", "hashSync"]) {
    const original = bcrypt[name] as (...args: unknown[]) => unknown;
    bcrypt[name] = (...args: unknown[]) => { hashes += 1; return original(...args); };
  }
  const first = await miss();
  const rest: number[] = [];
  for (let i = 0; i < 9; i++) rest.push(await miss());
  const median = rest.sort((a, b) => a - b)[4];
  assert.ok(median > 10, `the dummy compare runs (${median.toFixed(1)} ms)`);
  assert.equal(hashes, 0, "no bcrypt hash is built on a miss");
  assert.ok(first < median * 2, `first miss ${first.toFixed(1)} ms vs median ${median.toFixed(1)} ms: no extra hash on the first miss`);
  console.log(`login cold miss passed: first ${first.toFixed(1)} ms, median ${median.toFixed(1)} ms`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
