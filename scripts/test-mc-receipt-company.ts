// Security-checklist audit Batch C #2: a receipt file is read only inside its owner's company. A finance:view member
// (Manager / Admin) of company B who has a company-A receipt URL gets 404, as does a URL naming an unknown owner;
// the owner and company-A finance still open it. Local disposable Postgres and a temp folder only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";

import { GET } from "../src/app/api/receipts/files/[owner]/[file]/route";
import { savePrivateReceipt } from "../src/lib/private-receipt-storage";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const root = await mkdtemp(path.join(tmpdir(), "mc-receipt-company-"));
  process.env.RECEIPT_LOCAL_STORAGE_DIR = root;
  delete process.env.VERCEL;
  delete process.env.RECEIPT_STORAGE;
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const B = await fx.company("cmp_mc_rc_b", "Bravo");
    const ownerA = await fx.member(COMPANY_A, "mech-a", "MECHANIC");
    const adminA = await fx.member(COMPANY_A, "admin-a", "ADMIN");
    const managerB = await fx.member(B, "manager-b", "MANAGER");
    const adminB = await fx.member(B, "admin-b", "ADMIN");
    const saved = await savePrivateReceipt({ owner: ownerA.id, fileName: "r.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.7 synthetic") });
    const file = saved.receiptUrl.split("/").at(-1)!;
    const open = async (memberId: string, owner = ownerA.id) =>
      (await GET(fx.req(`/api/receipts/files/${owner}/${file}`, await fx.token(memberId)), fx.params({ owner, file }))).status;

    assert.equal(await open(ownerA.id), 200, "owner");
    assert.equal(await open(adminA.id), 200, "company-A finance");
    assert.equal(await open(managerB.id), 404, "company-B Manager with a company-A URL");
    assert.equal(await open(adminB.id), 404, "company-B Admin with a company-A URL");
    // Same file name under a company-B owner id does not exist either.
    assert.equal(await open(adminB.id, managerB.id), 404);
    assert.equal(await open(adminA.id, "no_such_owner"), 404, "unknown owner");
    console.log("receipt company passed: receipt files open only inside the owner's company; other companies get 404");
  } finally {
    await base.$disconnect();
    await rm(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
