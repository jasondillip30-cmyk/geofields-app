// Block 7 (Bore's call): before a receipt upload starts, the browser shrinks a photo with a native canvas (no library):
// at most RECEIPT_PHOTO_LONG_EDGE (2000 px) on the long edge, JPEG at about 80%. A photo that is already small enough
// (no larger than 2000 px and no bigger than the limit) is left alone, so nothing is re-compressed needlessly. If the
// result is still over the limit, one more pass at 1600 px (the floor: never smaller than that unless the photo already is).
// PDFs cannot be shrunk: a PDF over 4 MB is refused here with the friendly message, before anything is sent. Anything that
// is still over 4 MB is refused the same way. A photo the browser cannot decode (HEIC on most desktops, a damaged file)
// falls back to the original when that is under 4 MB. The server enforces the same 4 MB (413) whatever this does.
// The canvas steps are behind `ReceiptImageCodec` so the rules can be tested without a browser.
import {
  RECEIPT_CLIENT_TOO_LARGE_MESSAGE, RECEIPT_MAX_BYTES, RECEIPT_PHOTO_JPEG_QUALITY, RECEIPT_PHOTO_LONG_EDGE, RECEIPT_PHOTO_MIN_LONG_EDGE
} from "@/lib/receipt-upload-constants";

export type ReceiptPrepareResult = { ok: true; file: File; shrunk: boolean } | { ok: false; message: string };

export type DecodedImage = { width: number; height: number; source: unknown; close?: () => void };
export type ReceiptImageCodec = {
  /** null when the browser cannot decode this file (HEIC, damaged). */
  decode(file: File): Promise<DecodedImage | null>;
  /** JPEG bytes of the image drawn at width x height (white behind transparency), or null. */
  encodeJpeg(image: DecodedImage, width: number, height: number, quality: number): Promise<Blob | null>;
};

const IMAGE_EXTENSION = /\.(jpe?g|png|webp|heic|heif|gif|bmp|avif)$/i;
const blocked = { ok: false as const, message: RECEIPT_CLIENT_TOO_LARGE_MESSAGE };

export function isPdfFile(file: Pick<File, "name" | "type">) {
  return file.type === "application/pdf" || /\.pdf$/i.test(file.name);
}
export function isImageFile(file: Pick<File, "name" | "type">) {
  return file.type.startsWith("image/") || IMAGE_EXTENSION.test(file.name);
}

/** Block 8 (Scout N3): "Preparing photo…" is for a photo that is actually being shrunk, not for a PDF or other file. */
export function receiptNeedsPhotoPreparing(file: Pick<File, "name" | "type" | "size">) {
  return file.size > 0 && isImageFile(file) && !isPdfFile(file);
}

export async function prepareReceiptFile(file: File, codec: ReceiptImageCodec = browserImageCodec, maxBytes = RECEIPT_MAX_BYTES): Promise<ReceiptPrepareResult> {
  const original = { ok: true as const, file, shrunk: false };
  if (file.size <= 0) return original; // the server says "empty"
  if (isPdfFile(file) || !isImageFile(file)) return file.size > maxBytes ? blocked : original;

  let decoded: DecodedImage | null = null;
  try {
    decoded = await codec.decode(file);
  } catch {
    decoded = null;
  }
  if (!decoded || !(decoded.width > 0) || !(decoded.height > 0)) {
    return file.size > maxBytes ? blocked : original; // cannot shrink what cannot be read: send it as it is if it fits
  }
  try {
    const longEdge = Math.max(decoded.width, decoded.height);
    let previous = "";
    for (const target of [RECEIPT_PHOTO_LONG_EDGE, RECEIPT_PHOTO_MIN_LONG_EDGE]) {
      const scale = Math.min(1, target / longEdge);
      if (scale === 1 && file.size <= maxBytes) return original; // small enough already
      const width = Math.max(1, Math.round(decoded.width * scale));
      const height = Math.max(1, Math.round(decoded.height * scale));
      if (`${width}x${height}` === previous) break; // nothing smaller left to try
      previous = `${width}x${height}`;
      let blob: Blob | null = null;
      try {
        blob = await codec.encodeJpeg(decoded, width, height, RECEIPT_PHOTO_JPEG_QUALITY);
      } catch {
        blob = null;
      }
      if (!blob || blob.size <= 0) break;
      if (blob.size <= maxBytes) {
        // A small, already well-compressed original can come out bigger: keep the smaller one that fits.
        if (file.size <= maxBytes && blob.size >= file.size) return original;
        return { ok: true, file: new File([blob], jpegName(file.name), { type: "image/jpeg", lastModified: file.lastModified }), shrunk: true };
      }
    }
    return file.size > maxBytes ? blocked : original;
  } finally {
    decoded.close?.();
  }
}

function jpegName(name: string) {
  const base = name.replace(/\.[^./\\]+$/, "") || "receipt";
  return `${base}.jpg`;
}

/** Native browser implementation: createImageBitmap (EXIF orientation applied), an <img> as the fallback, and a canvas. */
export const browserImageCodec: ReceiptImageCodec = {
  async decode(file) {
    if (typeof createImageBitmap === "function") {
      try {
        const bitmap = await createImageBitmap(file, { imageOrientation: "from-image" });
        return { width: bitmap.width, height: bitmap.height, source: bitmap, close: () => bitmap.close() };
      } catch {
        // fall through to <img>
      }
    }
    if (typeof document === "undefined" || typeof URL === "undefined") return null;
    const url = URL.createObjectURL(file);
    try {
      const image = await new Promise<HTMLImageElement>((resolve, reject) => {
        const el = new Image();
        el.onload = () => resolve(el);
        el.onerror = () => reject(new Error("decode failed"));
        el.src = url;
      });
      return { width: image.naturalWidth, height: image.naturalHeight, source: image };
    } catch {
      return null;
    } finally {
      URL.revokeObjectURL(url);
    }
  },
  async encodeJpeg(image, width, height, quality) {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.fillStyle = "#ffffff";
    context.fillRect(0, 0, width, height);
    context.imageSmoothingQuality = "high";
    context.drawImage(image.source as CanvasImageSource, 0, 0, width, height);
    return new Promise<Blob | null>((resolve) => canvas.toBlob((blob) => resolve(blob), "image/jpeg", quality));
  }
};
