// Gevro rebrand gate (brand/REBRAND-PLAN.md section 5, criteria 1-4; Sentinel rename-risk must-dos). No database.
//  - brand config values match the approved guidelines;
//  - every shipped brand asset is a byte copy of the approved file (SHA-256 from brand/assets/SHA256SUMS);
//  - the dev-server identity marker is present on the sign-in page;
//  - the PWA keeps its id/start_url/scope and cache prefix; cookie names are unchanged;
//  - "GeoFields" in src/ and public/ appears only as tenant data or a kept (class B/C) identifier, never as product text.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

import { BRAND, PRODUCT_NAME } from "@/lib/brand";

const sha = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");
const read = (path: string) => readFileSync(path, "utf8");

function checkConfig() {
  assert.equal(BRAND.name, "Gevro");
  assert.equal(PRODUCT_NAME, BRAND.name);
  assert.equal(BRAND.tagline, "Intelligence beneath the surface.");
  assert.equal(BRAND.description, "Intelligence beneath the surface. Gevro is a technology platform for mining, drilling and mineral exploration.");
  assert.equal(BRAND.themeColor, "#000000");
  assert.ok(!/[™®]/.test(JSON.stringify(BRAND)), "no trademark marks before the checks clear");
}

// Approved hashes, copied from brand/assets/SHA256SUMS (Dec 3, 2026).
const APPROVED: Record<string, string> = {
  "src/app/favicon.ico": "f3a2d70e776ff2e61ba71f89a6bf1a95b5ad911f9a1d989e6909f5d71b83d676", // favicon.ico
  "src/app/icon.svg": "344235c224b58daae3606ab754d7e641b29e4abf519adb32722af03ca7af04d5", // favicon.svg
  "src/app/apple-icon.png": "f256ed3e8398b56602023bd842cfb222ab49e0b35d2eac78e10be7dcf34cbee7", // png/apple-touch-icon.png
  "public/brand/apple-touch-icon.png": "f256ed3e8398b56602023bd842cfb222ab49e0b35d2eac78e10be7dcf34cbee7",
  "public/brand/gevro-app-icon.svg": "0ebd4e1f2f72ac21e81b946f367e7c2d9cc06027cb39dc76bf86530f7ddd01d7",
  "public/offline-drilling-icon.svg": "0ebd4e1f2f72ac21e81b946f367e7c2d9cc06027cb39dc76bf86530f7ddd01d7", // gevro-app-icon.svg
  "public/brand/gevro-lockup-tagline-black.svg": "800125f7de8cad2fbd33d8a38696d11aa9d1f9b5193c1ec21215fa51733145bd",
  "public/brand/gevro-lockup-tagline-white.svg": "dc5c36a478b066d1b82e9b4ec8c2c21d2938be918252fb6bd81af4a5584ff107",
  "public/brand/gevro-monogram-g.svg": "af82752d896415a20c855984bcde9285980bd3c6fcb0cfdc6ed34f6496ff6eaf",
  "public/brand/gevro-wordmark-black.svg": "276ad4395ffd76894c0269a066cc6d33e20970fa5ed049214b0ed35b5899bc6e",
  "public/brand/gevro-wordmark-white.svg": "0bc3b87164da45c7406a2f4bcb0ff979de4e90a25060ceeba93dfd9fb6c0c7c8",
  "public/brand/icon-192.png": "73603d907e0bc7560aa39e8a3dc0dbce6371cfe299d6d95cec394a862e6ce41d",
  "public/brand/icon-512.png": "47ed1b63deb8de0b72cf1d43e0b0c4a418b2e1c1e80bd8c05db20a2977810dbd",
  "public/brand/icon-maskable-512.png": "6f7e6168a24c6360d60e82dabcb32d2c1ffb6e9d57b3d0fbe242728c2af875c9"
};

function checkAssets() {
  for (const [path, hash] of Object.entries(APPROVED)) assert.equal(sha(path), hash, `${path} is not the approved file`);
  const shipped = execFileSync("git", ["ls-files", "public/brand"], { encoding: "utf8" }).trim().split("\n");
  for (const path of shipped) assert.ok(APPROVED[path], `${path} has no approved hash`);
  for (const path of Object.values(BRAND.assets)) assert.ok(APPROVED[`public${path}`], `BRAND asset ${path} is not an approved file`);
}

function checkDevMarker() {
  const marker = /const APP_IDENTITY_MARKER = '([^']+)';/.exec(read("scripts/dev-server.ts"))?.[1];
  assert.equal(marker, 'data-app="gevro"');
  const login = read("src/app/login/page.tsx");
  assert.ok(login.includes(`<main ${marker}`), "the sign-in page must carry the dev-server marker");
  // Sentinel B2-14: both the shell and the Suspense fallback carry it (SSR may send either).
  for (const name of ["LoginShell", "LoginFallback"]) {
    const body = login.slice(login.indexOf(`function ${name}(`));
    assert.ok(body.slice(0, body.indexOf("\n}\n")).includes(`<main ${marker}`), `${name} must carry the dev-server marker`);
  }
}

function checkKeptIdentifiers() {
  const manifest = JSON.parse(read("public/offline-drilling.webmanifest"));
  assert.equal(manifest.id, "/offline-drilling.html");
  assert.equal(manifest.start_url, "/offline-drilling.html");
  assert.equal(manifest.scope, "/");
  assert.equal(manifest.name, "Gevro Offline Drilling");
  assert.equal(manifest.short_name, "Gevro Drill");
  const sw = read("public/offline-drilling-sw.js");
  assert.match(sw, /const CACHE = "gf-offline-drilling-v8";/);
  assert.match(sw, /key\.startsWith\("gf-offline-drilling-"\)/);
  const cookies = read("src/lib/auth/session-config.ts");
  assert.match(cookies, /__Host-gf_session/);
  assert.match(cookies, /"gf_session"/);
}

// Class B/C identifiers that keep the name on purpose (REBRAND-PLAN 2.3). Anything else is product text.
const KEPT = [
  /GEOFIELDS_[A-Z_]+/, /@geofields\.co\.tz/, /cmp_geofields/, /= "geofields";/, /geofields\.local/, /299 geofields/,
  /geofields\/auth\/v1\//, /"geofields\d+"/, /geofields-(local-dev-secret|dev-verify-pepper|company-scope)/,
  /geofields\.(inventorySidebarExpanded|companyContext\.v1)/, /geofields_forecasting_saved_scenarios_v1/,
  /\b(resolve|build)?GeoFields(DecisionCommand|CommandAnswer)\b/,
  /^src\/lib\/brand\.ts:\d+:\/\/ /, /^src\/lib\/db\/company-context\.ts:\d+:\/\*\* Company #1 \(GeoFields\)/
];

function checkNamingGate() {
  const hits = execFileSync("git", ["grep", "-n", "-i", "-E", "geo ?fields", "--", "src", "public"], { encoding: "utf8" })
    .trim().split("\n").filter(Boolean);
  const leftover = hits.filter((line) => !KEPT.some((pattern) => pattern.test(line)));
  assert.deepEqual(leftover, [], "product text still says GeoFields");
}

checkConfig();
checkAssets();
checkDevMarker();
checkKeptIdentifiers();
checkNamingGate();
console.log("test-brand: ok");
