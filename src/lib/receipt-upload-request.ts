// Scout block-5 F10: a receipt upload over the size limit (then 10 MB, now 4 MB, block 7) used to be cut off by Next's request-body cap (10 MB, applied because
// the app has a middleware), so request.formData() threw: 500 on expenses and stock, a generic 200 "Unable to extract"
// on the extractor. Now (1) next.config raises that cap to RECEIPT_BODY_CAP_BYTES (above the file limit, so a legal 4 MB
// file plus its multipart envelope is not itself truncated) and (2) every receipt route reads its multipart body through
// readReceiptFormData, which enforces the limit itself:
//   - a Content-Length over the limit is refused before the body is read;
//   - a missing, non-numeric or understated Content-Length does not matter: the bytes are counted as they stream in and
//     the request is refused as soon as the count passes the limit (the stream is cancelled; nothing is buffered beyond it);
//   - a body that is not readable multipart is a 400, not a 500.
// The file's own size, declared type and magic bytes are still checked by readCheckedReceiptUpload (private-receipt-storage).
import { RECEIPT_ENVELOPE_BYTES, RECEIPT_MAX_BYTES, RECEIPT_TOO_LARGE_MESSAGE } from "@/lib/receipt-upload-constants";

/** The largest legal receipt request: the file limit plus the multipart envelope and the other form fields. */
export const RECEIPT_REQUEST_MAX_BYTES = RECEIPT_MAX_BYTES + RECEIPT_ENVELOPE_BYTES;
export const RECEIPT_UNREADABLE_MESSAGE = "The upload could not be read. Choose the file again.";

export type ReceiptFormResult = { ok: true; form: FormData } | { ok: false; status: 400 | 413; message: string };

export async function readReceiptFormData(request: Request, limit = RECEIPT_REQUEST_MAX_BYTES): Promise<ReceiptFormResult> {
  const tooLarge = { ok: false as const, status: 413 as const, message: RECEIPT_TOO_LARGE_MESSAGE };
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    void request.body?.cancel().catch(() => undefined);
    return tooLarge;
  }
  const contentType = request.headers.get("content-type") || "";
  if (!request.body) return { ok: false, status: 400, message: RECEIPT_UNREADABLE_MESSAGE };
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limit) {
        await reader.cancel().catch(() => undefined);
        return tooLarge;
      }
      chunks.push(value);
    }
  } catch {
    return { ok: false, status: 400, message: RECEIPT_UNREADABLE_MESSAGE };
  }
  try {
    const form = await new Response(Buffer.concat(chunks), { headers: { "content-type": contentType } }).formData();
    return { ok: true, form };
  } catch {
    return { ok: false, status: 400, message: RECEIPT_UNREADABLE_MESSAGE };
  }
}
