// Block 7 (Sentinel optional): the middleware answers 413 for an API request that declares more than ~1 MB, except on the four
// receipt upload routes (4 MB file + envelope, which have their own 413 with the friendly message). No database.
// Also checks that the allow-list is exactly the set of routes that read multipart data, so a new upload route cannot be added
// without this list (and a new JSON route cannot quietly depend on a big body).
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";

import { API_BODY_MAX_BYTES, API_REQUEST_TOO_LARGE_MESSAGE, RECEIPT_UPLOAD_PATHS, apiRequestTooLarge, bodyStreamTooLarge, needsBodyCount } from "../src/lib/api-body-limit";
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

  // Block 8 (Scout N2): a chunked body (no Content-Length) is counted on a copy of the stream.
  const streamOf = (chunks: number, size: number, onPull?: () => void) => {
    let sent = 0;
    return new ReadableStream<Uint8Array>({ pull(controller) { if (sent >= chunks) return controller.close(); sent += 1; onPull?.(); controller.enqueue(new Uint8Array(size)); } });
  };
  const chunked = async (method: string, path: string, chunks: number, size: number, extra: Record<string, string> = {}) => {
    const res = await middleware(new NextRequest(`http://localhost${path}`, { method, headers: { "sec-fetch-site": "same-origin", "content-type": "application/json", ...extra }, body: streamOf(chunks, size), duplex: "half" } as unknown as ConstructorParameters<typeof NextRequest>[1]));
    return { status: res.status, body: res.status === 413 ? await res.json() : null };
  };
  assert.equal(needsBodyCount("/api/clients", "POST", null), true);
  assert.equal(needsBodyCount("/api/clients", "POST", "10"), false, "a declared length is the header rule's job");
  for (const odd of ["", " ", "abc", "1e9", "-5", "12abc", "1.5", "0x10"]) assert.equal(needsBodyCount("/api/clients", "POST", odd), true, `an unusable length ${JSON.stringify(odd)} is counted like a missing one`);
  for (const good of ["0", "10", " 10 ", "1048576", "99999999999"]) assert.equal(needsBodyCount("/api/clients", "POST", good), false, `a numeric length ${good} is the header rule's job`);
  assert.equal(needsBodyCount("/api/clients", "GET", null), false);
  assert.equal(needsBodyCount("/api/expenses", "POST", null), false, "receipt routes keep their own limit");
  assert.equal(needsBodyCount("/projects", "POST", null), false);
  assert.deepEqual(await chunked("POST", "/api/requisitions", 20, 64 * 1024), { status: 413, body: { message: API_REQUEST_TOO_LARGE_MESSAGE } }, "1.25 MB chunked is refused");
  assert.deepEqual(await chunked("POST", "/api/requisitions", 17, 64 * 1024), { status: 413, body: { message: API_REQUEST_TOO_LARGE_MESSAGE } }, "1 MB + 64 KB chunked is refused");
  assert.equal((await chunked("POST", "/api/requisitions", 16, 64 * 1024)).status, 401, "exactly 1 MB chunked passes the size rule (401: no session)");
  assert.equal((await chunked("POST", "/api/requisitions", 2, 50 * 1024)).status, 401, "100 KB chunked passes");
  assert.equal((await chunked("PATCH", "/api/auth/login", 40, 64 * 1024)).status, 413, "also on auth routes");
  // Wave 1 (Sentinel block 8 should-fix): an empty or unparseable Content-Length no longer skips the count.
  for (const odd of ["abc", "1e9", "-5", "12abc"]) {
    assert.equal((await chunked("POST", "/api/requisitions", 20, 64 * 1024, { "content-length": odd })).status, 413, `Content-Length ${JSON.stringify(odd)} + 1.25 MB body`);
    assert.equal((await chunked("POST", "/api/requisitions", 2, 50 * 1024, { "content-length": odd })).status, 401, `Content-Length ${JSON.stringify(odd)} + 100 KB body passes the size rule`);
  }
  assert.equal((await chunked("POST", "/api/expenses", 60, 64 * 1024)).status, 401, "3.75 MB chunked to a receipt route is not cut here");
  // It stops reading soon after the limit (does not drain a huge stream).
  let pulls = 0;
  assert.equal(await bodyStreamTooLarge(streamOf(10_000, 64 * 1024, () => { pulls += 1; })), true);
  assert.ok(pulls < 40, `stopped after ${pulls} chunks of 64 KB`);
  assert.equal(await bodyStreamTooLarge(null), false);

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
  console.log("api body limit passed: 413 over 1 MB (declared or counted when chunked) on every API route except the four receipt uploads (which keep their 4 MB rule), pages untouched, allow-list equals the multipart routes");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
