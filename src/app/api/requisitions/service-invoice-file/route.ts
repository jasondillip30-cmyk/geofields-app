// GF-7: stores the invoice/receipt photo for a service cost in the existing private receipt storage.
// The returned receiptUrl is what the receipt commit requires before it posts a service cost.
import { NextResponse, type NextRequest } from "next/server";

import { requireApiPermission } from "@/lib/auth/api-guard";
import { ReceiptUploadRejected, savePrivateReceiptUpload } from "@/lib/private-receipt-storage";
import { RECEIPT_MAX_BYTES, RECEIPT_TOO_LARGE_MESSAGE } from "@/lib/receipt-upload-constants";
import { readReceiptFormData } from "@/lib/receipt-upload-request";
import { canRaiseOrPostServiceRequisition } from "@/lib/service-requisition";
import { withCompanyRequest } from "@/lib/db/company-context";

export const runtime = "nodejs";

const MAX_BYTES = RECEIPT_MAX_BYTES; // 4 MB (block 7)
const ALLOWED_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/jpg",
  "image/png",
  "image/webp",
  "image/heic",
  "image/heif"
]);

async function handlePOST(request: NextRequest) {
  const auth = await requireApiPermission(request, "requisitions:view");
  if (!auth.ok) {
    return auth.response;
  }
  if (!canRaiseOrPostServiceRequisition(auth.session.role)) {
    return NextResponse.json({ message: "Only Office, Managers and Admins can attach a service invoice." }, { status: 403 });
  }
  // Scout F10: 413 here, before Next's body cap can cut the body.
  const read = await readReceiptFormData(request);
  if (!read.ok && read.status === 413) return NextResponse.json({ message: read.message }, { status: 413 });
  const form = read.ok ? read.form : null;
  const file = form?.get("file");
  if (!(file instanceof File) || file.size <= 0) {
    return NextResponse.json({ message: "Choose the invoice or receipt photo." }, { status: 400 });
  }
  if (file.size > MAX_BYTES) {
    return NextResponse.json({ message: RECEIPT_TOO_LARGE_MESSAGE }, { status: 413 });
  }
  if (!ALLOWED_TYPES.has(file.type)) {
    return NextResponse.json({ message: "Use a PDF or a photo (JPG, PNG, WebP, HEIC)." }, { status: 415 });
  }
  try {
    const saved = await savePrivateReceiptUpload(auth.session.userId, file);
    if (!saved) {
      return NextResponse.json({ message: "Choose the invoice or receipt photo." }, { status: 400 });
    }
    return NextResponse.json({ data: saved }, { status: 201 });
  } catch (error) {
    // The declared type passed above; the file's own bytes are checked in storage (Batch C #1).
    if (error instanceof ReceiptUploadRejected) return NextResponse.json({ message: error.message }, { status: error.status });
    return NextResponse.json({ message: "The invoice file could not be saved. Try again." }, { status: 503 });
  }
}

export const POST = withCompanyRequest(handlePOST);
