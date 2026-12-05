// Wave 1 release switches (staff-batch-plan section 2.1), updated for post-launch "Create a company" (Jason, Dec 5):
// Google sign-in and the 2FA QR code stay OFF (no route / no encoder). Company creation now has a route, gated by
// ENABLE_COMPANY_SIGNUP, which is OFF by default; turning the default on, or creating a Company row from anywhere
// but company-create.ts, fails this test. The one env-driven Google piece stays off unless all three GOOGLE_*
// variables are set. No database.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

import { googleConfigFromEnv } from "../src/lib/auth/accounts/google";
import { isCompanyPlansEnabled, isCompanySignupEnabled } from "../src/lib/feature-flags";

const files = execFileSync("git", ["ls-files", "src"], { encoding: "utf8" }).split("\n").filter((f) => /\.(ts|tsx)$/.test(f));

// 1. Google: off without the env, and nothing in src outside the library itself uses it.
assert.equal(googleConfigFromEnv({} as NodeJS.ProcessEnv), null);
assert.equal(googleConfigFromEnv({ GOOGLE_CLIENT_ID: "x", GOOGLE_CLIENT_SECRET: "y" } as unknown as NodeJS.ProcessEnv), null, "needs all three variables");
const users = files.filter((f) => f !== "src/lib/auth/accounts/google.ts" && /accounts\/google"|createAuthorizationRequest|exchangeAndVerify|resolveGoogleAccount|googleConfigFromEnv/.test(readFileSync(f, "utf8")));
assert.deepEqual(users, [], "no route, page or other library reaches Google sign-in");
assert.ok(!files.some((f) => /^src\/app\/.*google/i.test(f)), "no Google route or page");
assert.ok(!files.some((f) => /^src\/(app|components)\/.*(google-sign|sign-in-with-google|google-button)/i.test(f)), "no Google button");

// 2. New-company creation: the route exists and is gated by ENABLE_COMPANY_SIGNUP (OFF by default; Jason's OK at
// deploy time to turn it on). The picker and form are hidden when the flag is off. Only company-create.ts writes a
// Company row.
delete process.env.ENABLE_COMPANY_SIGNUP;
assert.equal(isCompanySignupEnabled(), false, "ENABLE_COMPANY_SIGNUP is OFF by default");
for (const v of ["0", "false", "", "off"]) {
  process.env.ENABLE_COMPANY_SIGNUP = v;
  assert.equal(isCompanySignupEnabled(), false, `flag stays OFF for ${JSON.stringify(v)}`);
}
delete process.env.ENABLE_COMPANY_SIGNUP;
const companyRoute = "src/app/api/companies/route.ts";
assert.ok(files.includes(companyRoute), "POST /api/companies exists");
const routeText = readFileSync(companyRoute, "utf8");
assert.match(routeText, /isCompanySignupEnabled\(\)/, "the route checks the flag");
assert.match(routeText, /status:\s*404/, "when the flag is OFF the route answers 404");
assert.match(routeText, /createCompanyForAccount/, "creates through the accounts helper");
const createPage = "src/app/choose-company/create/page.tsx";
assert.ok(files.includes(createPage), "the create-company page exists");
const createPageText = readFileSync(createPage, "utf8");
assert.match(createPageText, /isCompanySignupEnabled\(\)/, "the create page checks the flag");
assert.match(createPageText, /\bnotFound\s*\(/, "when the flag is OFF the create page calls notFound()");
assert.doesNotMatch(createPageText, /^\s*"use client"/m, "the create page is a server component so notFound() can return a real 404");
const creators = files.filter((f) => /\bcompany\.(create|createMany|upsert)\(|INSERT INTO "Company"/.test(readFileSync(f, "utf8")));
assert.deepEqual(creators, ["src/lib/auth/accounts/company-create.ts"], "only company-create.ts creates a Company row");

// 3. 2FA QR code: the enrolment page shows the setup key only, and there is no QR encoder in the dependencies.
const security = readFileSync("src/app/account/security/page.tsx", "utf8");
assert.match(security, /No QR code yet/);
const pkg = JSON.parse(readFileSync("package.json", "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> };
const deps = Object.keys({ ...pkg.dependencies, ...pkg.devDependencies });
assert.deepEqual(deps.filter((d) => /qrcode|qr-code|qr\.js|qrious|react-qr|node-qr/i.test(d)), [], "no QR encoder library");
assert.ok(!files.some((f) => /qr-?code(-image|-svg|-canvas)?\.(ts|tsx)$/i.test(f) && !/receipt|inventory/i.test(f)), "no QR component outside receipts");
assert.ok(existsSync("src/app/account/security/page.tsx"));

delete process.env.ENABLE_COMPANY_PLANS;
assert.equal(isCompanyPlansEnabled(), false, "ENABLE_COMPANY_PLANS is OFF by default");

console.log("wave 1 switches passed: Google sign-in has no route and no config, company creation is flag-gated OFF by default and only company-create.ts writes a Company, the 2FA QR code is not built, ENABLE_COMPANY_PLANS is OFF by default");
