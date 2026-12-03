export const receiptFileUnavailable = "File not available";

export function getReceiptFileResult({
  status,
  headers
}: Pick<Response, "status" | "headers">): "preview" | "download" | typeof receiptFileUnavailable {
  if (status !== 200) return receiptFileUnavailable;

  const contentType = headers.get("content-type")?.split(";")[0].trim().toLowerCase();
  if (contentType === "application/pdf" || (contentType?.startsWith("image/") && contentType !== "image/svg+xml")) {
    return "preview";
  }

  const disposition = headers.get("content-disposition")?.split(";")[0].trim().toLowerCase();
  if (contentType === "application/octet-stream" && disposition === "attachment") {
    return "download";
  }

  return receiptFileUnavailable;
}
