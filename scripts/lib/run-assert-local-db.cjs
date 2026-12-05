/* eslint-disable @typescript-eslint/no-require-imports -- CommonJS QA scripts must use require. */
// CommonJS entry used by .cjs QA scripts. Delegates to the shared TypeScript guard.
const { spawnSync } = require("node:child_process");
const path = require("node:path");

const result = spawnSync(
  process.execPath,
  ["--import", "tsx", path.join(__dirname, "assert-local-db.ts")],
  { stdio: "inherit", env: process.env }
);

if (result.error) {
  console.error("Local database guard failed to start.");
  process.exit(1);
}

if (result.status) {
  process.exit(result.status);
}
