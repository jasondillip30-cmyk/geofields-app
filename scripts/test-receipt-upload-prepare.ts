// Block 7 (Bore's call): the browser rules for a receipt before the upload starts. Photos are shrunk with a native canvas
// (about 2000 px on the long edge, never under 1600 px, JPEG about 80%); PDFs cannot be shrunk, so a PDF over 4 MB is blocked
// on the client, and so is anything still over 4 MB after shrinking; a photo the browser cannot decode (HEIC) falls back to
// the original when it is under 4 MB. The canvas steps sit behind a codec, so the rules run here without a browser (the real
// canvas is checked in Chrome against a built server: Forge notes f10/browser-shrink.cjs). No database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  RECEIPT_CLIENT_TOO_LARGE_MESSAGE, RECEIPT_MAX_BYTES, RECEIPT_PHOTO_JPEG_QUALITY, RECEIPT_PHOTO_LONG_EDGE, RECEIPT_PHOTO_MIN_LONG_EDGE,
  RECEIPT_PREPARING_MESSAGE, RECEIPT_TOO_LARGE_MESSAGE, RECEIPT_UPLOAD_HINT
} from "../src/lib/receipt-upload-constants";
import { prepareReceiptFile, receiptNeedsPhotoPreparing, type DecodedImage, type ReceiptImageCodec } from "../src/lib/receipt-upload-prepare";

const MB = 1024 * 1024;
const file = (name: string, type: string, bytes: number) => new File([new Uint8Array(bytes)], name, { type });

/** A codec whose "image" is just its size; encodes to the sizes given, in call order. */
function fakeCodec(dims: { width: number; height: number } | null | "throw", encodedSizes: number[]) {
  const calls: Array<{ width: number; height: number; quality: number }> = [];
  let closed = 0;
  const codec: ReceiptImageCodec = {
    async decode() {
      if (dims === "throw") throw new Error("cannot decode");
      return dims ? ({ ...dims, source: {}, close: () => { closed += 1; } } as DecodedImage) : null;
    },
    async encodeJpeg(_image, width, height, quality) {
      calls.push({ width, height, quality });
      const size = encodedSizes[calls.length - 1];
      return size === undefined ? null : new Blob([new Uint8Array(size)], { type: "image/jpeg" });
    }
  };
  return { codec, calls, closed: () => closed };
}

async function main() {
  // Wording is exactly Bore's, and the limits are what the brief says.
  assert.equal(RECEIPT_MAX_BYTES, 4 * MB);
  assert.equal(RECEIPT_UPLOAD_HINT, "Photo or PDF, up to 4 MB. Photos are shrunk automatically.");
  assert.equal(RECEIPT_PREPARING_MESSAGE, "Preparing photo…");
  assert.equal(RECEIPT_CLIENT_TOO_LARGE_MESSAGE, "This file is too large (4 MB maximum). For a PDF, try a photo of the page instead.");
  assert.equal(RECEIPT_TOO_LARGE_MESSAGE, "The file is too large (4 MB maximum).");
  assert.equal(RECEIPT_PHOTO_LONG_EDGE, 2000);
  assert.equal(RECEIPT_PHOTO_MIN_LONG_EDGE, 1600);
  assert.equal(RECEIPT_PHOTO_JPEG_QUALITY, 0.8);

  // PDFs: cannot be shrunk. Up to 4 MB passes unchanged; over it is blocked before any upload.
  const noCodec = fakeCodec(null, []);
  for (const f of [file("r.pdf", "application/pdf", 3 * MB), file("r.pdf", "", 4 * MB), file("R.PDF", "application/octet-stream", 100)]) {
    const r = await prepareReceiptFile(f, noCodec.codec);
    assert.ok(r.ok && r.file === f && !r.shrunk, `${f.name} ${f.size} passes unchanged`);
  }
  for (const f of [file("r.pdf", "application/pdf", 4 * MB + 1), file("scan.pdf", "", 9 * MB)]) {
    assert.deepEqual(await prepareReceiptFile(f, noCodec.codec), { ok: false, message: RECEIPT_CLIENT_TOO_LARGE_MESSAGE }, `${f.size} blocked`);
  }
  assert.equal(noCodec.calls.length, 0, "a PDF never touches the canvas");

  // A big phone photo: 4000x3000, 6 MB -> 2000x1500 at 0.8, a JPEG named .jpg.
  const phone = fakeCodec({ width: 4000, height: 3000 }, [900_000]);
  const shrunk = await prepareReceiptFile(file("IMG_0001.HEIC", "image/heic", 6 * MB), phone.codec);
  assert.ok(shrunk.ok && shrunk.shrunk);
  if (shrunk.ok) {
    assert.equal(shrunk.file.type, "image/jpeg");
    assert.equal(shrunk.file.name, "IMG_0001.jpg");
    assert.equal(shrunk.file.size, 900_000);
  }
  assert.deepEqual(phone.calls, [{ width: 2000, height: 1500, quality: 0.8 }]);
  assert.equal(phone.closed(), 1, "the decoded image is released");
  // Portrait: the long edge is the height.
  const portrait = fakeCodec({ width: 3000, height: 4000 }, [700_000]);
  await prepareReceiptFile(file("p.jpg", "image/jpeg", 5 * MB), portrait.codec);
  assert.deepEqual(portrait.calls, [{ width: 1500, height: 2000, quality: 0.8 }]);

  // A photo over 2000 px is shrunk even if it is under 4 MB.
  const mid = fakeCodec({ width: 3000, height: 2000 }, [500_000]);
  const midResult = await prepareReceiptFile(file("m.jpg", "image/jpeg", 3 * MB), mid.codec);
  assert.ok(midResult.ok && midResult.shrunk);
  assert.deepEqual(mid.calls, [{ width: 2000, height: 1333, quality: 0.8 }]);

  // Already small (<= 2000 px and under 4 MB): left alone, never re-compressed.
  const small = fakeCodec({ width: 1500, height: 1000 }, [1]);
  const smallFile = file("s.jpg", "image/jpeg", 1.5 * MB);
  const smallResult = await prepareReceiptFile(smallFile, small.codec);
  assert.ok(smallResult.ok && smallResult.file === smallFile && !smallResult.shrunk);
  assert.equal(small.calls.length, 0);

  // Still over 4 MB after the 2000 px pass: one more pass at 1600 px (the floor), then done.
  const stubborn = fakeCodec({ width: 4000, height: 3000 }, [4.5 * MB, 3 * MB]);
  const stubbornResult = await prepareReceiptFile(file("b.jpg", "image/jpeg", 9 * MB), stubborn.codec);
  assert.ok(stubbornResult.ok && stubbornResult.shrunk && stubbornResult.file.size === 3 * MB);
  assert.deepEqual(stubborn.calls.map((c) => Math.max(c.width, c.height)), [2000, 1600]);
  // Both passes too big: blocked with the friendly message.
  const hopeless = fakeCodec({ width: 4000, height: 3000 }, [5 * MB, 4.2 * MB]);
  assert.deepEqual(await prepareReceiptFile(file("h.jpg", "image/jpeg", 9 * MB), hopeless.codec), { ok: false, message: RECEIPT_CLIENT_TOO_LARGE_MESSAGE });
  assert.ok(hopeless.calls.every((c) => Math.max(c.width, c.height) >= RECEIPT_PHOTO_MIN_LONG_EDGE), "never under 1600 px");
  // A smaller photo is never scaled UP, and a second identical size is not tried twice.
  const tiny = fakeCodec({ width: 1200, height: 900 }, [5 * MB, 5 * MB]);
  assert.equal((await prepareReceiptFile(file("t.png", "image/png", 7 * MB), tiny.codec)).ok, false);
  assert.deepEqual(tiny.calls, [{ width: 1200, height: 900, quality: 0.8 }]);
  // An original that fits but would come out bigger is kept.
  const bigger = fakeCodec({ width: 2400, height: 1600 }, [3.9 * MB]);
  const keep = file("k.jpg", "image/jpeg", 3.5 * MB);
  const keepResult = await prepareReceiptFile(keep, bigger.codec);
  assert.ok(keepResult.ok && keepResult.file === keep);

  // Cannot decode (HEIC on a desktop browser, a damaged file): the original goes if it is under 4 MB, otherwise blocked.
  for (const dims of [null, "throw"] as const) {
    const heicSmall = file("a.heic", "image/heic", 3 * MB);
    const kept = await prepareReceiptFile(heicSmall, fakeCodec(dims, []).codec);
    assert.ok(kept.ok && kept.file === heicSmall, `undecodable ${dims}: original under 4 MB kept`);
    assert.deepEqual(await prepareReceiptFile(file("a.heic", "image/heic", 5 * MB), fakeCodec(dims, []).codec), { ok: false, message: RECEIPT_CLIENT_TOO_LARGE_MESSAGE });
  }
  // The canvas fails to encode: same fallback.
  const noBlob = fakeCodec({ width: 4000, height: 3000 }, []);
  assert.equal((await prepareReceiptFile(file("n.jpg", "image/jpeg", 3 * MB), noBlob.codec)).ok, true);
  assert.equal((await prepareReceiptFile(file("n.jpg", "image/jpeg", 6 * MB), noBlob.codec)).ok, false);

  // Anything else: under 4 MB goes (the server refuses the type with 415), over 4 MB is blocked. Empty goes (server says empty).
  assert.equal((await prepareReceiptFile(file("x.txt", "text/plain", 100), noCodec.codec)).ok, true);
  assert.equal((await prepareReceiptFile(file("x.txt", "text/plain", 5 * MB), noCodec.codec)).ok, false);
  assert.equal((await prepareReceiptFile(file("e.jpg", "image/jpeg", 0), noCodec.codec)).ok, true);

  // Every receipt upload UI uses the same rules: hint under the button, "Preparing photo…", the friendly error, and the
  // upload only starts with the prepared file.
  const ui = (path: string) => readFileSync(path, "utf8");
  for (const path of ["src/components/services/service-invoice-form.tsx", "src/components/inventory/inventory-manual-movement-modal.tsx", "src/components/inventory/receipt-intake-scan-step.tsx"]) {
    const src = ui(path);
    assert.match(src, /useReceiptFilePreparer\(\)/, `${path} prepares the file`);
    assert.match(src, /RECEIPT_UPLOAD_HINT/, `${path} shows the hint`);
    assert.match(src, /RECEIPT_PREPARING_MESSAGE/, `${path} shows Preparing photo…`);
    assert.match(src, /\.error &&/, `${path} shows the client error`);
  }
  // Block 8 (Scout N3): a blocked file is cleared from every picker, and "Preparing photo…" is for photos only.
  assert.match(ui("src/components/services/service-invoice-form.tsx"), /else if \(input\.files\?\.\[0\] === picked\) input\.value = ""/, "service invoice form clears a blocked file's name");
  for (const path of ["src/components/inventory/inventory-manual-movement-modal.tsx", "src/components/inventory/receipt-intake-scan-step.tsx"]) {
    assert.match(ui(path), /if \(!file && picked\) input\.value = ""/, `${path} clears a blocked file's name`);
  }
  assert.match(ui("src/lib/use-receipt-file-preparer.ts"), /setPreparing\(receiptNeedsPhotoPreparing\(file\)\)/);
  assert.equal(receiptNeedsPhotoPreparing(file("a.jpg", "image/jpeg", 3 * MB)), true);
  assert.equal(receiptNeedsPhotoPreparing(file("a.heic", "", 3 * MB)), true, "a photo picked without a MIME type is still a photo");
  assert.equal(receiptNeedsPhotoPreparing(file("a.pdf", "application/pdf", 3 * MB)), false);
  assert.equal(receiptNeedsPhotoPreparing(file("a.PDF", "", 6 * MB)), false);
  assert.equal(receiptNeedsPhotoPreparing(file("a.txt", "text/plain", 100)), false);
  assert.equal(receiptNeedsPhotoPreparing(file("e.jpg", "image/jpeg", 0)), false);
  assert.match(ui("src/components/services/service-invoice-form.tsx"), /await picker\.prepare\(picked\);\s*if \(file\) await upload\(file\)/);
  assert.match(ui("src/components/inventory/receipt-intake-camera-extraction.ts"), /prepareReceiptFile\(capture\.capturedFrameFile\)/, "camera frames follow the same rule");
  assert.ok(!/event\.target\.files\?\.\[0\] \|\| null\)\s*\}/.test(ui("src/components/inventory/inventory-manual-movement-modal.tsx")), "no raw file straight into the form");
  console.log("receipt upload prepare passed: photos shrunk to 2000 px / JPEG 80% (floor 1600), PDFs and anything over 4 MB blocked before upload with the exact copy, undecodable photos fall back to the original under 4 MB, the three upload forms (stock movement, receipt intake, service invoice) and the camera path wired");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
