// Scout block-5 F10: uploads over 4 MB get a clean 413 ("The file is too large (4 MB maximum).") instead of a 500
// (expenses, stock) or a 200 "Unable to extract" (extract). readReceiptFormData enforces the limit itself: Content-Length
// over the limit is refused unread; a missing, garbage or UNDERSTATED Content-Length is caught by counting the streamed
// bytes; unreadable multipart is a 400. next.config raises Next's own body cap above the limit so it never truncates first.
// No database. The real built-server check (5 MB upload on every route) is in the Forge notes (f10/).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import nextConfig from "../next.config";
import { RECEIPT_MAX_BYTES, RECEIPT_TOO_LARGE_MESSAGE } from "../src/lib/private-receipt-storage";
import { RECEIPT_BODY_CAP_BYTES, RECEIPT_ENVELOPE_BYTES } from "../src/lib/receipt-upload-constants";
import { readReceiptFormData, RECEIPT_REQUEST_MAX_BYTES, RECEIPT_UNREADABLE_MESSAGE } from "../src/lib/receipt-upload-request";

const MB = 1024 * 1024;
async function multipart(fileBytes: number) {
  const form = new FormData();
  form.set("amount", "12.50");
  const bytes = new Uint8Array(fileBytes);
  bytes.set(Buffer.from("%PDF-1.7"), 0);
  form.set("receipt", new File([bytes], "r.pdf", { type: "application/pdf" }));
  const probe = new Request("http://localhost/x", { method: "POST", body: form });
  return { body: new Uint8Array(await probe.arrayBuffer()), contentType: probe.headers.get("content-type")! };
}
const chunked = (body: Uint8Array, size = 64 * 1024) => new ReadableStream<Uint8Array>({
  start(controller) { for (let i = 0; i < body.length; i += size) controller.enqueue(body.subarray(i, i + size)); controller.close(); }
});
const req = (stream: ReadableStream<Uint8Array>, contentType: string, headers: Record<string, string> = {}) =>
  new Request("http://localhost/x", { method: "POST", headers: { "content-type": contentType, ...headers }, body: stream, duplex: "half" } as RequestInit);

async function main() {
  assert.ok(RECEIPT_BODY_CAP_BYTES > RECEIPT_REQUEST_MAX_BYTES && RECEIPT_REQUEST_MAX_BYTES > RECEIPT_MAX_BYTES, "next cap > request limit > file limit");
  assert.equal((nextConfig.experimental as { middlewareClientMaxBodySize?: number }).middlewareClientMaxBodySize, RECEIPT_BODY_CAP_BYTES, "Next's body cap raised above the limit");

  // A file at the limit is read, with its fields.
  const ok = await multipart(RECEIPT_MAX_BYTES);
  assert.ok(RECEIPT_ENVELOPE_BYTES >= 256 * 1024 && RECEIPT_BODY_CAP_BYTES === 5 * MB, "cap 5 MB, envelope allowance 512 KB");
  assert.ok(ok.body.length < RECEIPT_BODY_CAP_BYTES, "...and under Next's own cap");
  assert.ok(ok.body.length < RECEIPT_REQUEST_MAX_BYTES, "a 4 MB file plus envelope fits (and is under Next's cap)");
  const fine = await readReceiptFormData(req(chunked(ok.body), ok.contentType, { "content-length": String(ok.body.length) }));
  assert.ok(fine.ok);
  if (fine.ok) {
    assert.equal(fine.form.get("amount"), "12.50");
    assert.equal((fine.form.get("receipt") as File).size, RECEIPT_MAX_BYTES);
  }

  // 3.9 MB reads fine.
  const almost = await multipart(Math.floor(3.9 * MB));
  assert.ok((await readReceiptFormData(req(chunked(almost.body), almost.contentType, { "content-length": String(almost.body.length) }))).ok, "3.9 MB passes");
  // 5 MB: honest Content-Length (refused before reading), missing Content-Length, understated, garbage.
  const big = await multipart(5 * MB);
  const expected = { ok: false, status: 413, message: RECEIPT_TOO_LARGE_MESSAGE };
  assert.deepEqual(await readReceiptFormData(req(chunked(big.body), big.contentType, { "content-length": String(big.body.length) })), expected, "honest length");
  assert.deepEqual(await readReceiptFormData(req(chunked(big.body), big.contentType)), expected, "no Content-Length (chunked)");
  assert.deepEqual(await readReceiptFormData(req(chunked(big.body), big.contentType, { "content-length": "1000" })), expected, "understated length");
  assert.deepEqual(await readReceiptFormData(req(chunked(big.body), big.contentType, { "content-length": "not-a-number" })), expected, "garbage length");
  // A body Next has already cut at its own cap (5 MB) of a much bigger upload is still seen as too large.
  const huge = await multipart(40 * MB);
  assert.deepEqual(await readReceiptFormData(req(chunked(huge.body.subarray(0, RECEIPT_BODY_CAP_BYTES)), huge.contentType)), expected, "cut at Next's cap");
  // The declared-length refusal does not read the body at all.
  let pulled = 0;
  const neverRead = new ReadableStream<Uint8Array>({ pull() { pulled += 1; } });
  assert.deepEqual(await readReceiptFormData(req(neverRead, big.contentType, { "content-length": String(20 * MB) })), expected);
  assert.equal(pulled <= 1, true, "oversized declared length: body not consumed");

  // Not readable: 400, never a throw.
  const bad = await readReceiptFormData(req(chunked(new Uint8Array(Buffer.from("not multipart at all"))), "multipart/form-data; boundary=zzz"));
  assert.deepEqual(bad, { ok: false, status: 400, message: RECEIPT_UNREADABLE_MESSAGE });
  assert.deepEqual(await readReceiptFormData(new Request("http://localhost/x", { method: "POST" })), { ok: false, status: 400, message: RECEIPT_UNREADABLE_MESSAGE }, "no body");

  // Every receipt route reads its upload through the helper (none calls formData() on the raw request any more).
  for (const file of ["src/app/api/expenses/route.ts", "src/app/api/inventory/movements/route.ts", "src/app/api/inventory/receipt-intake/extract/route.ts", "src/app/api/requisitions/service-invoice-file/route.ts"]) {
    const src = readFileSync(file, "utf8");
    assert.match(src, /await readReceiptFormData\(request\)/, file);
    assert.doesNotMatch(src, /request\.formData\(\)/, `${file}: raw formData() left`);
  }
  console.log("receipt upload request passed: 5 MB gets 413 with an honest, missing, understated or garbage Content-Length and when cut at Next's cap; 4 MB reads; unreadable is 400; all four receipt routes use the helper");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
