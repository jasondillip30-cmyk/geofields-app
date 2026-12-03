// Wave 1 release switches (staff-batch-plan section 2.1): Google sign-in, new-company creation and the 2FA QR code are OFF.
// Nothing here needs a flag: there is no route or page that reaches them, and the one env-driven piece (Google) is
// off unless all three GOOGLE_* variables are set. This test fails if someone wires one of them in without a decision.
// No database.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

import { googleConfigFromEnv } from "../src/lib/auth/accounts/google";

const files = execFileSync("git", ["ls-files", "src"], { encoding: "utf8" }).split("\n").filter((f) => /\.(ts|tsx)$/.test(f));

// 1. Google: off without the env, and nothing in src outside the library itself uses it.
assert.equal(googleConfigFromEnv({} as NodeJS.ProcessEnv), null);
assert.equal(googleConfigFromEnv({ GOOGLE_CLIENT_ID: "x", GOOGLE_CLIENT_SECRET: "y" } as unknown as NodeJS.ProcessEnv), null, "needs all three variables");
const users = files.filter((f) => f !== "src/lib/auth/accounts/google.ts" && /accounts\/google"|createAuthorizationRequest|exchangeAndVerify|resolveGoogleAccount|googleConfigFromEnv/.test(readFileSync(f, "utf8")));
assert.deepEqual(users, [], "no route, page or other library reaches Google sign-in");
assert.ok(!files.some((f) => /^src\/app\/.*google/i.test(f)), "no Google route or page");
assert.ok(!files.some((f) => /^src\/(app|components)\/.*(google-sign|sign-in-with-google|google-button)/i.test(f)), "no Google button");

// 2. New-company creation: no route, page or library creates a Company row.
assert.ok(!files.some((f) => /^src\/app\/api\/(companies|company|admin\/compan)/i.test(f)), "no company API route");
assert.ok(!files.some((f) => /^src\/app\/(companies|company|new-company|create-company|onboarding)/i.test(f)), "no company creation page");
const creators = files.filter((f) => /\bcompany\.(create|createMany|upsert)\(|INSERT INTO "Company"/.test(readFileSync(f, "utf8")));
assert.deepEqual(creators, [], "nothing in src creates a Company");

// 3. 2FA QR code: the enrolment page shows the setup key only, and there is no QR encoder in the dependencies.
const security = readFileSync("src/app/account/security/page.tsx", "utf8");
assert.match(security, /No QR code yet/);
const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
assert.deepEqual(deps.filter((d) => /qrcode|qr-code|qr\.js|qrious|react-qr|node-qr/i.test(d)), [], "no QR encoder library");
assert.ok(!files.some((f) => /qr-?code(-image|-svg|-canvas)?\.(ts|tsx)$/i.test(f) && !/receipt|inventory/i.test(f)), "no QR component outside receipts");
assert.ok(existsSync("src/app/account/security/page.tsx"));

console.log("wave 1 switches passed: Google sign-in has no route and no config, no company can be created, the 2FA QR code is not built");
