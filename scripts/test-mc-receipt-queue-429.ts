// Wave 1 (Sentinel block 8 should-fix): with the receipt scan queue full, POST /api/inventory/receipt-intake/extract answers
// 429 at once, after the permission check and before the upload is read or stored; with room again it carries on.
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";

import { POST as extract } from "../src/app/api/inventory/receipt-intake/extract/route";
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
    console.log("receipt queue 429 passed: full queue answers 429 with the message before reading the upload, 401 comes first, and work is accepted again once there is room");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
