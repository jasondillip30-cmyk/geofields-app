// Block 7 (Sentinel optional): an upper bound on the size of an API request, checked in the middleware before any route runs.
// Next buffers a request body up to `middlewareClientMaxBodySize` (5 MB, next.config.ts) whenever a middleware exists, so
// without this every route would take up to 5 MB per request. Only the four receipt upload routes carry files (4 MB plus
// the multipart envelope, receipt-upload-request.ts); everything else is small JSON: the largest legitimate bodies are a
// drilling report or a stock-usage batch (tens of KB), the copilot page context (rows are cut to ~10 per section), and the
// offline sync, which posts ONE queued report per request (no photos or files in the payload).
// Pure (no imports) so the Edge middleware and tests can share it.
export const API_BODY_MAX_BYTES = 1024 * 1024;

/** The only API routes that accept files. Keep in step with the routes that read multipart data (a test checks it). */
export const RECEIPT_UPLOAD_PATHS: readonly string[] = [
  "/api/expenses",
  "/api/inventory/movements",
  "/api/inventory/receipt-intake/extract",
  "/api/requisitions/service-invoice-file"
];

export const API_REQUEST_TOO_LARGE_MESSAGE = "This request is too large.";

/** True when `contentLength` (the header value) declares more than the limit for this API path. Not a number: left to the route. */
export function apiRequestTooLarge(pathname: string, contentLength: string | null): boolean {
  if (!pathname.startsWith("/api/") || !contentLength || !/^\d+$/.test(contentLength.trim())) return false;
  if (Number(contentLength) <= API_BODY_MAX_BYTES) return false;
  const path = pathname.replace(/\/+$/, "");
  return !RECEIPT_UPLOAD_PATHS.includes(path);
}

/** The part of the rule that does not depend on the headers: is this an API route that may not carry a big body? */
export function apiBodyLimited(pathname: string): boolean {
  return pathname.startsWith("/api/") && !RECEIPT_UPLOAD_PATHS.includes(pathname.replace(/\/+$/, ""));
}

/**
 * True when the body has to be counted: a limited API route, a method with a body, and no USABLE declared length. Wave 1
 * (Sentinel block 8 should-fix): an empty or unparseable Content-Length ("", "abc", "1e9", "-5") is treated like a missing one,
 * so it cannot be used to skip both the header rule (which only reads digits) and the count.
 */
export function needsBodyCount(pathname: string, method: string, contentLength: string | null): boolean {
  const usable = contentLength !== null && /^\d+$/.test(contentLength.trim());
  return apiBodyLimited(pathname) && method !== "GET" && method !== "HEAD" && !usable;
}

/**
 * Block 8 (Scout N2): a body sent without Content-Length (chunked) is not covered by the header rule. Count the bytes of a COPY of
 * the stream (the caller passes `request.clone().body`; the route still gets the original) and stop as soon as the limit is
 * passed; at most limit + one chunk is read. Browsers always send a length, so this is for scripts and proxies.
 */
export async function bodyStreamTooLarge(body: ReadableStream<Uint8Array> | null): Promise<boolean> {
  if (!body) return false;
  const reader = body.getReader();
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return false;
      total += value?.byteLength ?? 0;
      if (total > API_BODY_MAX_BYTES) return true;
    }
  } catch {
    return false; // unreadable: the route reports it
  } finally {
    void reader.cancel().catch(() => undefined);
  }
}
