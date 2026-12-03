import assert from "node:assert/strict";

import { getReceiptFileResult } from "../src/components/ui/receipt-file-response";

const notFound = new Response(JSON.stringify({ message: "Receipt not found." }), {
  status: 404,
  headers: { "content-type": "application/json" }
});

assert.equal(getReceiptFileResult(notFound), "File not available");
assert.equal(getReceiptFileResult(new Response(notFound.body, { headers: notFound.headers })), "File not available");

for (const status of [401, 403, 404, 503]) {
  const response = new Response("error", { status, headers: { "content-type": "application/pdf" } });
  assert.equal(getReceiptFileResult(response), "File not available");
}

for (const contentType of ["application/pdf", "image/jpeg", "image/png", "image/webp", "image/heic"]) {
  const response = new Response("file", { headers: { "content-type": contentType } });
  assert.equal(getReceiptFileResult(response), "preview");
}

for (const contentType of ["text/html", "text/plain", "image/svg+xml", "application/octet-stream"]) {
  const response = new Response("unexpected", { headers: { "content-type": contentType } });
  assert.equal(getReceiptFileResult(response), "File not available");
}

const attachment = new Response("file", {
  headers: {
    "content-type": "application/octet-stream",
    "content-disposition": 'attachment; filename="receipt.bin"'
  }
});
assert.equal(getReceiptFileResult(attachment), "download");

console.log("Receipt file response checks passed.");
