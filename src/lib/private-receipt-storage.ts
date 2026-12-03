import { randomUUID } from "node:crypto";
import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

import { del, get, put } from "@vercel/blob";

import { RECEIPT_MAX_BYTES, RECEIPT_TOO_LARGE_MESSAGE } from "@/lib/receipt-upload-constants";

const types: Record<string, string> = {
  pdf: "application/pdf",
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  heic: "image/heic",
  heif: "image/heif",
  bin: "application/octet-stream"
};

const ownerPattern = /^[a-zA-Z0-9_-]{1,128}$/;
const filePattern = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(pdf|jpg|png|webp|heic|heif|bin)$/;
export const privateReceiptUrlPrefix = "/api/receipts/files/";

export function usesPrivateBlobReceipts() {
  return process.env.VERCEL === "1" || process.env.RECEIPT_STORAGE === "blob";
}

function blobToken() {
  const token = process.env.BLOB_READ_WRITE_TOKEN?.trim();
  if (!token) throw new Error("Private receipt storage is not configured.");
  return token;
}

function localReceiptRoot() {
  return process.env.RECEIPT_LOCAL_STORAGE_DIR?.trim() || path.join(process.cwd(), "tmp", "private-receipts");
}

export function isReceiptFileKey(owner: string, file: string) {
  return ownerPattern.test(owner) && filePattern.test(file);
}

export async function savePrivateReceipt({
  owner, fileName, mimeType, buffer
}: {
  owner: string;
  fileName: string;
  mimeType: string;
  buffer: Buffer;
}) {
  if (!ownerPattern.test(owner) || buffer.length === 0) throw new Error("Invalid receipt attachment.");
  const normalizedType = mimeType === "image/jpg" ? "image/jpeg" : mimeType;
  const extension = Object.keys(types).find((key) => types[key] === normalizedType) || "bin";
  const file = `${randomUUID()}.${extension}`;
  const key = `receipts/${owner}/${file}`;
  if (usesPrivateBlobReceipts()) {
    await put(key, buffer, { access: "private", addRandomSuffix: false, contentType: types[extension], token: blobToken() });
  } else {
    const dir = path.join(localReceiptRoot(), owner);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await writeFile(path.join(dir, file), buffer, { mode: 0o600, flag: "wx" });
  }
  return { receiptUrl: `${privateReceiptUrlPrefix}${owner}/${file}`, receiptFileName: fileName };
}

/**
 * Uploaded receipts (expenses, stock movements, service invoices; security-checklist audit Batch C #1): 4 MB at most,
 * and only a PDF or a JPEG / PNG / WebP / HEIC / HEIF photo, decided by the file's first bytes (the browser's declared
 * type must also be one of these, or blank / octet-stream as some phones send). The stored type is the sniffed one.
 */
export { RECEIPT_MAX_BYTES, RECEIPT_TOO_LARGE_MESSAGE };
export const RECEIPT_TYPE_MESSAGE = "Use a PDF or a photo (JPG, PNG, WebP, HEIC).";
const DECLARED_OK = new Set(["", "application/octet-stream", "application/pdf", "image/jpeg", "image/jpg", "image/png", "image/webp", "image/heic", "image/heif"]);
const HEIF_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1", "heif"]);

export class ReceiptUploadRejected extends Error {
  constructor(message: string, public status: 413 | 415) { super(message); }
}

/** The receipt type from the file's magic bytes, or null when it is not an allowed type. */
export function sniffReceiptType(bytes: Uint8Array): string | null {
  const ascii = (start: number, end: number) => String.fromCharCode(...bytes.subarray(start, end));
  if (bytes.length >= 5 && ascii(0, 5) === "%PDF-") return "application/pdf";
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => bytes[i] === b)) return "image/png";
  if (bytes.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  if (bytes.length >= 12 && ascii(4, 8) === "ftyp") {
    const brand = ascii(8, 12).toLowerCase();
    if (HEIF_BRANDS.has(brand)) return brand.startsWith("he") && brand !== "heif" ? "image/heic" : "image/heif";
  }
  return null;
}

/** Checks size, declared type and magic bytes; throws ReceiptUploadRejected (413 / 415). */
export async function readCheckedReceiptUpload(file: File) {
  if (file.size > RECEIPT_MAX_BYTES) throw new ReceiptUploadRejected(RECEIPT_TOO_LARGE_MESSAGE, 413);
  if (!DECLARED_OK.has((file.type || "").toLowerCase())) throw new ReceiptUploadRejected(RECEIPT_TYPE_MESSAGE, 415);
  const buffer = Buffer.from(await file.arrayBuffer());
  if (buffer.length > RECEIPT_MAX_BYTES) throw new ReceiptUploadRejected(RECEIPT_TOO_LARGE_MESSAGE, 413);
  const mimeType = sniffReceiptType(buffer);
  if (!mimeType) throw new ReceiptUploadRejected(RECEIPT_TYPE_MESSAGE, 415);
  return { buffer, mimeType };
}

export async function savePrivateReceiptUpload(owner: string, file: File) {
  if (file.size <= 0) return null;
  const { buffer, mimeType } = await readCheckedReceiptUpload(file);
  return savePrivateReceipt({ owner, fileName: file.name, mimeType, buffer });
}

/**
 * Sentinel S7: removes a receipt that savePrivateReceipt stored but that will not be used (the scan queue filled up after the upload
 * was stored, so the request is answered 429 and nothing refers to the file). Takes the `receiptUrl` savePrivateReceipt returned;
 * a URL that is not one of ours is ignored. Best effort: it never throws (a failed delete must not turn the 429 into a 500), and
 * returns whether the file is gone.
 */
export async function deletePrivateReceipt(receiptUrl: string): Promise<boolean> {
  if (!receiptUrl.startsWith(privateReceiptUrlPrefix)) return false;
  const [owner, file, ...rest] = receiptUrl.slice(privateReceiptUrlPrefix.length).split("/");
  if (rest.length > 0 || !owner || !file || !isReceiptFileKey(owner, file)) return false;
  try {
    if (usesPrivateBlobReceipts()) await del(`receipts/${owner}/${file}`, { token: blobToken() });
    else await unlink(path.join(localReceiptRoot(), owner, file));
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT";
  }
}

export async function readPrivateReceipt(owner: string, file: string) {
  if (!isReceiptFileKey(owner, file)) return null;
  if (usesPrivateBlobReceipts()) {
    const result = await get(`receipts/${owner}/${file}`, { access: "private", token: blobToken(), useCache: false });
    return result?.statusCode === 200 ? result.stream : null;
  }
  try {
    return new Uint8Array(await readFile(path.join(localReceiptRoot(), owner, file)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export function privateReceiptContentType(file: string) {
  return types[file.split(".").at(-1) || "bin"] || types.bin;
}
