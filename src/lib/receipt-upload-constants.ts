// Plain constants (no imports) so next.config.ts can read them. See src/lib/receipt-upload-request.ts (Scout F10).
/** next.config experimental.middlewareClientMaxBodySize: above the 10 MB receipt limit plus its multipart envelope, so an overflow is always seen. */
export const RECEIPT_BODY_CAP_BYTES = 16 * 1024 * 1024;
