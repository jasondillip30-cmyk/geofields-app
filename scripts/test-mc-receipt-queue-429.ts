// Wave 1 (Sentinel block 8 should-fix): with the receipt scan queue full, POST /api/inventory/receipt-intake/extract answers
// 429 at once, after the permission check and before the upload is read or stored; with room again it carries on.
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";
import sharp from "sharp";

import { POST as extract } from "../src/app/api/inventory/receipt-intake/extract/route";
import { deletePrivateReceipt, privateReceiptUrlPrefix, savePrivateReceipt } from "../src/lib/private-receipt-storage";
import { RECEIPT_EXTRACTION_MAX_PENDING, RECEIPT_QUEUE_FULL_MESSAGE, receiptExtractionBacklog, runReceiptExtractionExclusively } from "../src/lib/receipt-extraction-queue";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  try {
    assert.equal(await base.user.count(), 0, "start with an empty disposable database");
    const admin = await fx.member(COMPANY_A, "queueadmin", "ADMIN");
    const token = await fx.token(admin.id);
    const post = async (withSession = true) => {
      const form = new FormData();
      form.set("receipt", new File([new Uint8Array(32)], "r.jpg", { type: "image/jpeg" }));
      const res = await extract(new NextRequest("http://localhost/api/inventory/receipt-intake/extract", { method: "POST", headers: { ...(withSession ? { cookie: "gf_session=" + token } : {}) }, body: form }));
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };

    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const held = Array.from({ length: RECEIPT_EXTRACTION_MAX_PENDING }, () => runReceiptExtractionExclusively(() => gate));
    assert.equal(receiptExtractionBacklog(), RECEIPT_EXTRACTION_MAX_PENDING);
    const full = await post();
    assert.equal(full.status, 429);
    assert.equal(full.body.message ?? full.body.error, RECEIPT_QUEUE_FULL_MESSAGE);
    assert.equal((await post(false)).status, 401, "no session: still 401, not 429 (auth runs first)");
    assert.equal(await base.expense.count(), 0);
    assert.equal(receiptExtractionBacklog(), RECEIPT_EXTRACTION_MAX_PENDING, "the refusal queued nothing");
    release();
    await Promise.all(held);
    assert.equal(receiptExtractionBacklog(), 0);
    const room = await post();
    assert.notEqual(room.status, 429, "with room again the request is processed (it fails later, as a 32-byte file is not a receipt)");
    // Sentinel S7: the queue fills AFTER the early check, while the upload is being read and stored: the answer is the same 429, and the
    // blob/file that was stored for this upload is deleted (nothing refers to it). Local storage stands in for the private blob store.
    const dir = mkdtempSync(path.join(os.tmpdir(), "gf-receipt-s7-"));
    const previousDir = process.env.RECEIPT_LOCAL_STORAGE_DIR;
    process.env.RECEIPT_LOCAL_STORAGE_DIR = dir;
    const realArrayBuffer = Blob.prototype.arrayBuffer;
    let release2!: () => void;
    const gate2 = new Promise<void>((resolve) => { release2 = resolve; });
    const held2: Array<Promise<unknown>> = [];
    let armed = false;
    Blob.prototype.arrayBuffer = async function patched(this: Blob) {
      const bytes = await realArrayBuffer.call(this);
      if (armed) { armed = false; held2.push(runReceiptExtractionExclusively(() => gate2)); } // the last free slot is taken while this upload is read
      return bytes;
    };
    try {
      const raw = Buffer.alloc(200 * 200 * 3);
      let seed = 11; for (let i = 0; i < raw.length; i += 1) { seed = (seed * 1664525 + 1013904223) % 4294967296; raw[i] = 90 + ((seed >>> 24) % 100); }
      const jpeg = await sharp(raw, { raw: { width: 200, height: 200, channels: 3 } }).jpeg({ quality: 70 }).toBuffer();
      const postImage = async () => {
        const form = new FormData();
        form.set("receipt", new File([new Uint8Array(jpeg)], "late.jpg", { type: "image/jpeg" }));
        const res = await extract(new NextRequest("http://localhost/api/inventory/receipt-intake/extract", { method: "POST", headers: { cookie: "gf_session=" + token }, body: form }));
        return { status: res.status, body: (await res.json()) as Record<string, unknown> };
      };
      const filesNow = () => (existsSync(dir) ? readdirSync(dir, { recursive: true }).filter((f) => /\.(jpg|png|bin|webp|pdf|heic|heif)$/.test(String(f))) : []);
      const slots = Array.from({ length: RECEIPT_EXTRACTION_MAX_PENDING - 1 }, () => runReceiptExtractionExclusively(() => gate2));
      assert.equal(receiptExtractionBacklog(), RECEIPT_EXTRACTION_MAX_PENDING - 1, "one free slot: the early check passes");
      armed = true;
      const late = await postImage();
      assert.equal(armed, false, "the upload was read and the last slot was taken meanwhile");
      assert.deepEqual([late.status, late.body.message ?? late.body.error], [429, RECEIPT_QUEUE_FULL_MESSAGE], "late queue-full is the same 429");
      assert.deepEqual(filesNow(), [], "the stored upload was deleted again");
      release2();
      await Promise.all([...slots, ...held2]);
      // The helper: deletes what savePrivateReceipt stored, ignores anything that is not one of its URLs, never throws.
      const stored = await savePrivateReceipt({ owner: "someowner", fileName: "x.jpg", mimeType: "image/jpeg", buffer: Buffer.from([1, 2, 3]) });
      assert.equal(filesNow().length, 1);
      for (const bad of ["https://example.invalid/x.jpg", `${privateReceiptUrlPrefix}../../etc/passwd`, `${privateReceiptUrlPrefix}someowner/not-a-key.jpg`, `${privateReceiptUrlPrefix}someowner/a/b.jpg`]) assert.equal(await deletePrivateReceipt(bad), false, bad);
      assert.equal(filesNow().length, 1, "nothing else was touched");
      assert.equal(await deletePrivateReceipt(stored.receiptUrl), true);
      assert.deepEqual(filesNow(), []);
      assert.equal(await deletePrivateReceipt(stored.receiptUrl), true, "already gone is fine");
    } finally {
      Blob.prototype.arrayBuffer = realArrayBuffer;
      release2();
      if (previousDir === undefined) delete process.env.RECEIPT_LOCAL_STORAGE_DIR; else process.env.RECEIPT_LOCAL_STORAGE_DIR = previousDir;
      rmSync(dir, { recursive: true, force: true });
    }
    console.log("receipt queue 429 passed: full queue answers 429 with the message before reading the upload, 401 comes first, and work is accepted again once there is room; a queue that fills after the upload was stored also answers 429 and deletes the stored file");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
