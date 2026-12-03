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
