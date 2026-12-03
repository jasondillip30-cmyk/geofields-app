// Block 8 (Scout N1): one receipt scan took ~50 s and +1.4 GB (several in a row 4-6 GB). Cause: every QR variant (regions x
// upscales x enhancements, both passes) was rendered up front as raw RGBA, ~1 GB held before the first decode, even when the
// first variant would have decoded. Now variants are planned and rendered one at a time, identical-width renders are skipped,
// a scan stops trying variants after a time budget (RECEIPT_QR_BUDGET_MS, default 8 s) and continues with OCR, and scans run
// one at a time per instance. Real QR detection is unchanged (a real QR still decodes on its first variant). No database.
// Measured on a built server in the Forge notes (f13/): 1.8 GB -> 0.57 GB peak and 48 s -> 15 s for one scan before the budget
// was lowered; 3 in parallel 3.96 GB -> 0.82 GB.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { BarcodeFormat, EncodeHintType, QRCodeWriter } from "@zxing/library";
import sharp from "sharp";

import { planQrDetectionVariants } from "@/lib/inventory-receipt-intake-qr-detection";
import { extractQrDataFromReceipt } from "@/lib/inventory-receipt-intake-qr-pipeline";
import { RECEIPT_EXTRACTION_MAX_PENDING, RECEIPT_QUEUE_FULL_MESSAGE, ReceiptQueueFullError, receiptExtractionBacklog, receiptExtractionQueueFull, runReceiptExtractionExclusively } from "@/lib/receipt-extraction-queue";
import { MAX_QR_DETECTION_BUDGET_MS, MIN_QR_DETECTION_BUDGET_MS, resolveQrDetectionBudgetMs } from "@/lib/inventory-receipt-intake-qr-pipeline";

const mb = (n: number) => n / 1048576;
const TRA_URL = "https://verify.tra.go.tz/0192C43691_190351";

async function qrOnReceipt(width: number, height: number) {
  const hints = new Map<EncodeHintType, unknown>();
  hints.set(EncodeHintType.MARGIN, 4);
  const matrix = new QRCodeWriter().encode(TRA_URL, BarcodeFormat.QR_CODE, 240, 240, hints);
  const px = Buffer.alloc(240 * 240 * 4);
  for (let y = 0; y < 240; y += 1) for (let x = 0; x < 240; x += 1) { const o = (y * 240 + x) * 4; const c = matrix.get(x, y) ? 0 : 255; px[o] = px[o + 1] = px[o + 2] = c; px[o + 3] = 255; }
  const qr = await sharp(px, { raw: { width: 240, height: 240, channels: 4 } }).png().toBuffer();
  return sharp({ create: { width, height, channels: 3, background: { r: 244, g: 244, b: 240 } } })
    .composite([{ input: qr, left: Math.round(width * 0.6), top: Math.round(height * 0.5) }]).jpeg({ quality: 80 }).toBuffer();
}

async function noisePhoto(width: number, height: number) {
  const raw = Buffer.alloc(width * height * 3);
  let seed = 7; for (let i = 0; i < raw.length; i += 1) { seed = (seed * 1664525 + 1013904223) % 4294967296; raw[i] = 90 + ((seed >>> 24) % 100); }
  return sharp(raw, { raw: { width, height, channels: 3 } }).jpeg({ quality: 70 }).toBuffer();
}

async function main() {
  // 1. Planning does no pixel work and is the same set as before (6 regions x 3 / 6 enhancements x widths).
  const photo = await noisePhoto(1200, 900);
  const image = sharp(photo, { failOn: "none" });
  const t0 = Date.now();
  const pass1 = planQrDetectionVariants({ image, width: 1200, height: 900, enhancementMode: "pass1", labelPrefix: "pass1-primary" });
  const pass2 = planQrDetectionVariants({ image, width: 1200, height: 900, enhancementMode: "pass2", labelPrefix: "pass2-enhanced" });
  assert.ok(Date.now() - t0 < 500, "planning renders nothing");
  assert.ok(pass1.length > 0 && pass2.length > pass1.length, "both passes are planned");
  assert.ok(pass1.every((p) => p.label.startsWith("pass1-primary-")) && new Set(pass1.map((p) => p.label)).size === pass1.length, "labels are unique and keep their prefix");
  const first = await pass1[0].render();
  assert.ok(first && first.data.length === first.width * first.height * 4, "a variant renders to raw RGBA when asked");
  // On a wide image 2x and 3x are the same picture (width capped at 3000): planned once.
  const wide = sharp(await noisePhoto(2400, 1800), { failOn: "none" });
  const labelsOf = (plans: Array<{ label: string }>) => plans.map((p) => p.label);
  const widePlan = planQrDetectionVariants({ image: wide, width: 2400, height: 1800, enhancementMode: "pass1" });
  const narrowPlan = planQrDetectionVariants({ image, width: 1200, height: 900, enhancementMode: "pass1" });
  assert.ok(labelsOf(narrowPlan).includes("qr-crop-full-original-3x-pad0"), "1200 px: 1x, 2x and 3x are different pictures");
  assert.ok(labelsOf(widePlan).includes("full-image-original-2x-pad0") && !labelsOf(widePlan).includes("full-image-original-3x-pad0"), "2400 px: 3x would equal 2x (both capped at 3000), so it is not planned");
  assert.equal(new Set(labelsOf(widePlan)).size, widePlan.length);

  // 2. A real QR on a receipt-sized photo still decodes (first variants), well inside the budget.
  const withQr = await qrOnReceipt(1200, 900);
  const started = Date.now();
  const decoded = await extractQrDataFromReceipt({ fileBuffer: withQr, mimeType: "image/jpeg", mode: "decode-only" });
  assert.equal(decoded.decodeStatus, "DECODED");
  assert.equal(decoded.rawValue, TRA_URL);
  assert.ok(Date.now() - started < 8000, `a real QR decodes quickly (${Date.now() - started} ms)`);

  // 3. A photo with no QR: the scan gives up at the budget (3 s here) instead of trying every variant, and memory stays low.
  process.env.RECEIPT_QR_BUDGET_MS = "3000";
  const rssBefore = process.memoryUsage().rss;
  let peak = rssBefore;
  const sampler = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 50);
  const t1 = Date.now();
  const none = await extractQrDataFromReceipt({ fileBuffer: photo, mimeType: "image/jpeg", mode: "decode-only" });
  clearInterval(sampler);
  const took = Date.now() - t1;
  delete process.env.RECEIPT_QR_BUDGET_MS;
  assert.equal(none.detected, false);
  assert.ok(none.debug, "attempt trail is reported");
  assert.ok(took < 12000, `stops near the budget instead of trying every variant (${took} ms)`);
  assert.ok((none.debug?.attemptedPasses.length ?? 0) < (pass1.length + pass2.length) * 2, "fewer attempts than the full plan");
  assert.ok(mb(peak - rssBefore) < 700, `peak growth ${mb(peak - rssBefore).toFixed(0)} MB stays far below the old ~1 GB-plus`);

  // 4. Scans run one at a time, in order; a failing job does not block the next.
  let running = 0; let maxRunning = 0; const order: number[] = [];
  const job = (n: number, fail = false) => runReceiptExtractionExclusively(async () => {
    running += 1; maxRunning = Math.max(maxRunning, running); order.push(n);
    await new Promise((r) => setTimeout(r, 15));
    running -= 1;
    if (fail) throw new Error("boom");
    return n;
  });
  assert.equal(RECEIPT_EXTRACTION_MAX_PENDING, 4);
  const results = await Promise.allSettled([job(1), job(2, true), job(3), job(4)]);
  assert.equal(maxRunning, 1, "never two at once");
  assert.deepEqual(order, [1, 2, 3, 4], "first in, first out");
  assert.deepEqual(results.map((r) => r.status), ["fulfilled", "rejected", "fulfilled", "fulfilled"]);
  assert.equal(receiptExtractionBacklog(), 0, "nothing left waiting");

  // Wave 1 (Sentinel block 8 should-fix): the queue is bounded; the next job is refused at once and the others are unharmed.
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const held = Array.from({ length: RECEIPT_EXTRACTION_MAX_PENDING }, (_, i) => runReceiptExtractionExclusively(async () => { await gate; return i; }));
  assert.equal(receiptExtractionBacklog(), RECEIPT_EXTRACTION_MAX_PENDING);
  assert.equal(receiptExtractionQueueFull(), true);
  let refusedJobStarted = false;
  const refused = runReceiptExtractionExclusively(async () => { refusedJobStarted = true; return 99; });
  await assert.rejects(refused, (error: unknown) => error instanceof ReceiptQueueFullError && error.message === RECEIPT_QUEUE_FULL_MESSAGE);
  assert.equal(refusedJobStarted, false, "a refused job never runs");
  assert.equal(receiptExtractionBacklog(), RECEIPT_EXTRACTION_MAX_PENDING, "a refusal does not count as pending");
  release();
  assert.deepEqual(await Promise.all(held), [0, 1, 2, 3], "the accepted jobs all finish, in order");
  assert.equal(receiptExtractionBacklog(), 0);
  assert.equal(receiptExtractionQueueFull(), false);
  assert.equal(await runReceiptExtractionExclusively(async () => "again"), "again", "accepts work again once there is room");

  // Wave 1 (Sentinel block 8 should-fix): RECEIPT_QR_BUDGET_MS is clamped; junk gives the default.
  assert.deepEqual([MIN_QR_DETECTION_BUDGET_MS, MAX_QR_DETECTION_BUDGET_MS], [2000, 15000]);
  for (const [raw, expected] of [[undefined, 8000], ["", 8000], ["  ", 8000], ["abc", 8000], ["NaN", 8000], ["Infinity", 8000], ["0", 8000], ["-5", 8000], ["1", 2000], ["1999", 2000], ["2000", 2000], ["3000", 3000], ["8000", 8000], ["15000", 15000], ["15001", 15000], ["99999999", 15000], ["1e9", 15000], ["2500.6", 2501]] as const) {
    assert.equal(resolveQrDetectionBudgetMs(raw), expected, `RECEIPT_QR_BUDGET_MS=${String(raw)}`);
  }
  const src = readFileSync("src/lib/inventory-receipt-intake.ts", "utf8");
  assert.match(src, /export function extractReceiptData\([^)]*\)[^{]*\{\s*return runReceiptExtractionExclusively/);
  const route = readFileSync("src/app/api/inventory/receipt-intake/extract/route.ts", "utf8");
  assert.ok(route.indexOf("receiptExtractionQueueFull()") > route.indexOf("requireAnyApiPermission(") && route.indexOf("receiptExtractionQueueFull()") < route.indexOf("readReceiptFormData(request)"), "the route refuses with 429 after auth and before it reads the upload");
  assert.equal((route.match(/ReceiptQueueFullError/g) ?? []).length >= 3, true, "and maps a queue that filled meanwhile to 429 at both call sites");
  assert.match(src, /export function extractQrDataOnly\([^)]*\)[^{]*\{\s*return runReceiptExtractionExclusively/);
  console.log("receipt extraction load passed: variants planned and rendered one at a time, duplicate widths skipped, real QR still decodes first, no-QR photos stop at the budget with low memory, scans serialized FIFO");
}

main().catch((error) => { console.error(error); process.exit(1); });
