// Plain constants (no imports) so next.config.ts, the server routes and the browser can all read them.
// Block 7 (Bore's call): receipts are at most 4 MB. Photos are shrunk in the browser before upload (src/lib/receipt-upload-prepare.ts);
// PDFs cannot be shrunk, so a PDF is allowed only up to 4 MB too. 4 MB plus the multipart envelope also fits under Vercel's
// 4.5 MB request body limit, so the friendly 413 below comes from this app, not from the platform.
export const RECEIPT_MAX_BYTES = 4 * 1024 * 1024;
/** The multipart envelope and the other form fields of any receipt route fit well inside this. */
export const RECEIPT_ENVELOPE_BYTES = 512 * 1024;
/** next.config experimental.middlewareClientMaxBodySize: just above the largest legal receipt request (file + envelope), so an overflow is always seen by the route. */
export const RECEIPT_BODY_CAP_BYTES = 5 * 1024 * 1024;

export const RECEIPT_TOO_LARGE_MESSAGE = "The file is too large (4 MB maximum).";
/** Browser side, before an upload starts. */
export const RECEIPT_CLIENT_TOO_LARGE_MESSAGE = "This file is too large (4 MB maximum). For a PDF, try a photo of the page instead.";
export const RECEIPT_PREPARING_MESSAGE = "Preparing photo…";
export const RECEIPT_UPLOAD_HINT = "Photo or PDF, up to 4 MB. Photos are shrunk automatically.";

/** Photos are drawn to a canvas no larger than this on the long edge, then JPEG at about 80%. */
export const RECEIPT_PHOTO_LONG_EDGE = 2000;
/** If that is still over the limit, one more pass at this size (the floor: never smaller than this, unless the photo already is). */
export const RECEIPT_PHOTO_MIN_LONG_EDGE = 1600;
export const RECEIPT_PHOTO_JPEG_QUALITY = 0.8;
