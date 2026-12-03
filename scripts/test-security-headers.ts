// Sentinel security-checklist audit, Batch A: next.config sets poweredByHeader false and baseline security headers
// on every route, with no-referrer kept on the token pages (listed after the default so it wins). No database.
// The live check (next start + curl) is in the security-fixes report.
import assert from "node:assert/strict";

import nextConfig, { CSP_REPORT_ONLY, PERMISSIONS_POLICY } from "../next.config";

async function main() {
  assert.equal(nextConfig.poweredByHeader, false);
  const rules = await nextConfig.headers!();
  const all = rules.find((r) => r.source === "/:path*");
  assert.ok(all, "a rule for every route");
  const get = (key: string) => all!.headers.find((h) => h.key === key)?.value;
  assert.equal(get("X-Frame-Options"), "DENY");
  assert.equal(get("X-Content-Type-Options"), "nosniff");
  assert.equal(get("Referrer-Policy"), "strict-origin-when-cross-origin");
  assert.equal(get("Permissions-Policy"), PERMISSIONS_POLICY);
  assert.match(PERMISSIONS_POLICY, /camera=\(self\)/);
  assert.match(PERMISSIONS_POLICY, /microphone=\(\)/);
  assert.equal(get("Content-Security-Policy-Report-Only"), CSP_REPORT_ONLY);
  assert.match(CSP_REPORT_ONLY, /frame-ancestors 'none'/);
  assert.match(CSP_REPORT_ONLY, /object-src 'none'/);
  assert.equal(get("Content-Security-Policy"), undefined, "enforced CSP comes later; Report-Only first");
  const allIndex = rules.indexOf(all!);
  for (const source of ["/reset-password", "/invite", "/invite/:token*", "/join", "/join/:token*"]) {
    const rule = rules.find((r) => r.source === source);
    assert.ok(rule && rules.indexOf(rule) > allIndex, `${source} after the default rule`);
    assert.deepEqual(rule!.headers, [{ key: "Referrer-Policy", value: "no-referrer" }]);
  }
  console.log("security headers passed: no x-powered-by; frame, nosniff, referrer, permissions and report-only CSP on every route; no-referrer on token pages");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
