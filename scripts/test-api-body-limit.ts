// Block 7 (Sentinel optional): the middleware answers 413 for an API request that declares more than ~1 MB, except on the four
// receipt upload routes (4 MB file + envelope, which have their own 413 with the friendly message). No database.
// Also checks that the allow-list is exactly the set of routes that read multipart data, so a new upload route cannot be added
// without this list (and a new JSON route cannot quietly depend on a big body).
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";

import { API_BODY_MAX_BYTES, API_REQUEST_TOO_LARGE_MESSAGE, RECEIPT_UPLOAD_PATHS, apiRequestTooLarge } from "../src/lib/api-body-limit";
import { RECEIPT_MAX_BYTES } from "../src/lib/receipt-upload-constants";
import { middleware } from "../src/middleware";

process.env.AUTH_SECRET ||= "t".repeat(48);
const MB = 1024 * 1024;

async function call(method: string, path: string, headers: Record<string, string>) {
  const res = await middleware(new NextRequest(`http://localhost${path}`, { method, headers: { "sec-fetch-site": "same-origin", ...headers } }));
  return { status: res.status, body: res.status === 413 ? await res.json() : null };
}

async function main() {
  assert.equal(API_BODY_MAX_BYTES, MB);
  assert.ok(RECEIPT_MAX_BYTES > API_BODY_MAX_BYTES, "the receipt routes need more than the general limit");

  // Pure rule.
  assert.equal(apiRequestTooLarge("/api/clients", String(MB)), false, "exactly 1 MB is fine");
  assert.equal(apiRequestTooLarge("/api/clients", String(MB + 1)), true);
  assert.equal(apiRequestTooLarge("/api/clients", null), false, "no Content-Length: left to the route and Next's 5 MB cap");
  for (const bad of ["", "abc", "-5", "1e9", "1.5"]) assert.equal(apiRequestTooLarge("/api/clients", bad), false, `unparseable '${bad}' is left to the route`);
  assert.equal(apiRequestTooLarge("/projects", String(50 * MB)), false, "pages are not API routes");
  for (const path of RECEIPT_UPLOAD_PATHS) {
    assert.equal(apiRequestTooLarge(path, String(5 * MB)), false, `${path} may carry a receipt`);
    assert.equal(apiRequestTooLarge(path + "/", String(5 * MB)), false, `${path}/ too`);
  }
  assert.equal(apiRequestTooLarge("/api/expenses/abc", String(2 * MB)), true, "only the exact upload paths are exempt");
  assert.equal(apiRequestTooLarge("/api/inventory/movements/x", String(2 * MB)), true);

  // Through the middleware (before any session check, so it needs no cookie).
  for (const [method, path] of [["POST", "/api/clients"], ["POST", "/api/drilling-reports"], ["PATCH", "/api/offline-drilling"], ["POST", "/api/auth/login"], ["POST", "/api/safety-incidents"], ["POST", "/api/ai/copilot/contextual-chat"]]) {
    const big = await call(method, path, { "content-length": String(MB + 1) });
    assert.deepEqual({ status: big.status, body: big.body }, { status: 413, body: { message: API_REQUEST_TOO_LARGE_MESSAGE } }, `${method} ${path}`);
    assert.equal((await call(method, path, { "content-length": String(200 * 1024) })).status === 413, false, `${method} ${path}: 200 KB passes the size rule`);
  }
  for (const path of RECEIPT_UPLOAD_PATHS) {
    const r = await call("POST", path, { "content-length": String(RECEIPT_MAX_BYTES + 400 * 1024) });
    assert.notEqual(r.status, 413, `${path}: a legal receipt request is not cut by the middleware (it answers 401 without a session)`);
    assert.equal(r.status, 401);
  }
  assert.notEqual((await call("GET", "/projects", { "content-length": String(20 * MB) })).status, 413, "pages are untouched");

  // The allow-list is exactly the routes that read multipart data.
  const apiRoot = join(process.cwd(), "src/app/api");
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (name === "route.ts" && /formData\(|readReceiptFormData\(|arrayBuffer\(|req\.body|request\.body/.test(readFileSync(full, "utf8"))) {
        found.push("/api/" + full.slice(apiRoot.length + 1).replace(/\/route\.ts$/, ""));
      }
    }
  };
  walk(apiRoot);
  assert.deepEqual(found.sort(), [...RECEIPT_UPLOAD_PATHS].sort(), "the upload allow-list is exactly the routes that read multipart or raw bodies");
  console.log("api body limit passed: 413 over 1 MB on every API route except the four receipt uploads (which keep their 4 MB rule), pages untouched, allow-list equals the multipart routes");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
