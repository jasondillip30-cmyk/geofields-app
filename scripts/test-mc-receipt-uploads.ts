// Security-checklist audit Batch C #1: expense and stock-movement receipt uploads (and the service-invoice upload,
// which shares the storage call) accept only a PDF or a JPEG / PNG / WebP / HEIC photo, decided by the file's magic
// bytes, at most 10 MB; otherwise 415 / 413 and nothing is stored. Local disposable Postgres and a temp folder only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";

import { POST as postExpense } from "../src/app/api/expenses/route";
import { POST as postMovement } from "../src/app/api/inventory/movements/route";
import { POST as postExtract } from "../src/app/api/inventory/receipt-intake/extract/route";
import { POST as postServiceInvoice } from "../src/app/api/requisitions/service-invoice-file/route";
import { RECEIPT_MAX_BYTES, sniffReceiptType } from "../src/lib/private-receipt-storage";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const bytes = (...parts: Array<string | number[]>) => new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...Buffer.from(p, "latin1")] : p)));
const PDF = bytes("%PDF-1.7\n", "synthetic");
const JPEG = bytes([0xff, 0xd8, 0xff, 0xe0], "synthetic");
const PNG = bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "synthetic");
const WEBP = bytes("RIFF", [1, 0, 0, 0], "WEBPVP8 ");
const HEIC = bytes([0, 0, 0, 24], "ftypheic", [0, 0, 0, 0]);
const HEIF = bytes([0, 0, 0, 24], "ftypmif1", [0, 0, 0, 0]);
const EXE = bytes("MZ", [0x90, 0, 3, 0]);
const HTML = bytes("<html><script>alert(1)</script></html>");
const SVG = bytes("<svg xmlns=\"http://www.w3.org/2000/svg\"/>");

async function main() {
  // Magic bytes.
  assert.equal(sniffReceiptType(PDF), "application/pdf");
  assert.equal(sniffReceiptType(JPEG), "image/jpeg");
  assert.equal(sniffReceiptType(PNG), "image/png");
  assert.equal(sniffReceiptType(WEBP), "image/webp");
  assert.equal(sniffReceiptType(HEIC), "image/heic");
  assert.equal(sniffReceiptType(HEIF), "image/heif");
  for (const bad of [EXE, HTML, SVG, bytes("%PD"), bytes(), bytes("plain text receipt")]) assert.equal(sniffReceiptType(bad), null);

  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const root = await mkdtemp(path.join(tmpdir(), "mc-receipt-uploads-"));
  process.env.RECEIPT_LOCAL_STORAGE_DIR = root;
  delete process.env.VERCEL;
  delete process.env.RECEIPT_STORAGE;
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const manager = await fx.member(COMPANY_A, "manager-up", "MANAGER");
    const t = await fx.token(manager.id);
    const send = async (route: (request: NextRequest) => Promise<Response>, url: string, fields: Record<string, string>, file: { data: Uint8Array; name: string; type: string } | null) => {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) form.set(k, v);
      if (file) form.set("receipt", new File([Buffer.from(file.data)], file.name, { type: file.type }));
      const res = await route(new NextRequest("http://localhost" + url, { method: "POST", body: form, headers: { cookie: "gf_session=" + t, "x-forwarded-for": "192.0.2.10" } }));
      return { status: res.status, body: (await res.json().catch(() => null)) as { message?: string } | null };
    };
    const expense = (file: { data: Uint8Array; name: string; type: string }) => send(postExpense, "/api/expenses", { date: "2026-11-01", amount: "12.50", category: "Fuel", submissionMode: "draft" }, file);
    const movement = (file: { data: Uint8Array; name: string; type: string }) => send(postMovement, "/api/inventory/movements", { itemId: "no-such-item", movementType: "IN", quantity: "1" }, file);
    const stored = async () => (await readdir(root, { recursive: true })).filter((f) => /\.[a-z]+$/.test(f)).length;
    const big = new Uint8Array(RECEIPT_MAX_BYTES + 1);
    big.set(PDF);

    for (const [label, call] of [["expense", expense], ["movement", movement]] as const) {
      const cases: Array<[string, { data: Uint8Array; name: string; type: string }, number]> = [
        ["exe named pdf", { data: EXE, name: "r.pdf", type: "application/pdf" }, 415],
        ["html as image", { data: HTML, name: "r.jpg", type: "image/jpeg" }, 415],
        ["svg", { data: SVG, name: "r.svg", type: "image/svg+xml" }, 415],
        ["html declared", { data: PDF, name: "r.html", type: "text/html" }, 415],
        ["text pdf", { data: bytes("not really a pdf"), name: "r.pdf", type: "application/pdf" }, 415],
        ["over 10 MB", { data: big, name: "big.pdf", type: "application/pdf" }, 413]
      ];
      for (const [name, file, status] of cases) {
        const r = await call(file);
        assert.equal(r.status, status, `${label}: ${name}`);
      }
    }
    assert.equal(await stored(), 0, "nothing stored for a refused file");

    // Scout block-5 F10: 12 MB bodies (past the file limit AND the request limit) on all four receipt routes: 413 with the
    // friendly message, never a 500 / 200; also with no Content-Length and with a lying (understated) one. Nothing stored.
    const twelve = new Uint8Array(12 * 1024 * 1024);
    twelve.set(PDF);
    const tooLarge = "The file is too large (10 MB maximum).";
    const bigForm = (field: string, fields: Record<string, string>) => {
      const form = new FormData();
      for (const [k, v] of Object.entries(fields)) form.set(k, v);
      form.set(field, new File([Buffer.from(twelve)], "big.pdf", { type: "application/pdf" }));
      return form;
    };
    const targets: Array<[string, string, (request: NextRequest) => Promise<Response>, string, Record<string, string>]> = [
      ["expense", "/api/expenses", postExpense, "receipt", { date: "2026-11-01", amount: "12.50", category: "Fuel" }],
      ["stock", "/api/inventory/movements", postMovement, "receipt", { itemId: "x", movementType: "IN", quantity: "1" }],
      ["extract", "/api/inventory/receipt-intake/extract", postExtract, "receipt", {}],
      ["service invoice", "/api/requisitions/service-invoice-file", postServiceInvoice, "file", {}]
    ];
    for (const [label, url, route, field, fields] of targets) {
      for (const mode of ["form body", "no content-length", "understated content-length"] as const) {
        const probe = new Request("http://localhost" + url, { method: "POST", body: bigForm(field, fields) });
        const raw = new Uint8Array(await probe.arrayBuffer());
        const headers: Record<string, string> = { cookie: "gf_session=" + t, "x-forwarded-for": "192.0.2.11", "content-type": probe.headers.get("content-type")! };
        if (mode === "understated content-length") headers["content-length"] = "1000";
        const request = mode === "form body"
          ? new NextRequest("http://localhost" + url, { method: "POST", body: bigForm(field, fields), headers: { cookie: headers.cookie, "x-forwarded-for": "192.0.2.11" } })
          : new NextRequest("http://localhost" + url, { method: "POST", headers, body: new ReadableStream<Uint8Array>({ start(c) { for (let i = 0; i < raw.length; i += 65536) c.enqueue(raw.subarray(i, i + 65536)); c.close(); } }), duplex: "half" } as ConstructorParameters<typeof NextRequest>[1]);
        const res = await route(request);
        const body = (await res.json().catch(() => null)) as { message?: string } | null;
        assert.equal(res.status, 413, `${label} (${mode}) over 10 MB: 413`);
        assert.equal(body?.message, tooLarge, `${label} (${mode}): friendly message`);
      }
    }
    assert.equal(await stored(), 0, "nothing stored for the 12 MB uploads");

    // Allowed: a real PNG, a PDF and a HEIC with a blank declared type (some phones send none) are stored with the
    // sniffed type.
    for (const file of [{ data: PNG, name: "r.png", type: "image/png" }, { data: PDF, name: "r.pdf", type: "application/pdf" }, { data: HEIC, name: "r.heic", type: "" }]) {
      const r = await expense(file);
      assert.equal(r.status, 201, `expense ${file.name}: ${r.body?.message}`);
    }
    const files = (await readdir(path.join(root, manager.id))).map((f) => f.split(".").at(-1)).sort();
    assert.deepEqual(files, ["heic", "pdf", "png"]);
    console.log("receipt uploads passed: magic-byte allowlist and 10 MB cap on expense and movement uploads; 12 MB gets a clean 413 on expense, stock, extract and service invoice (with or without Content-Length); refused files are not stored");
  } finally {
    await base.$disconnect();
    await rm(root, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
