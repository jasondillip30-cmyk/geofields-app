// Repeatable isolation sweep from Sentinel's create-company probe (the original under
// geofields-team/reviews/create-company-sentinel-probe/ is left untouched). With ENABLE_COMPANY_SIGNUP
// ON in-process, create company N against the local disposable DB, then walk every src/app/api route
// as that new Admin against company A's ids (synthetic marker ZZSECRETA). Assert 0 leaks, A's data
// hash is unchanged, and an A-owned receipt is 404 for N and 200 for A. Synthetic data only.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";

import { POST as createCompany } from "../src/app/api/companies/route";
import { signAccountToken } from "../src/lib/auth/session";
import { savePrivateReceipt } from "../src/lib/private-receipt-storage";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const MARK = "ZZSECRETA";
const DETAILS = { country: "TZ", defaultCurrency: "TZS", timezone: "Africa/Dar_es_Salaam", registrationNumber: "R", tin: "" };

function walk(dir: string, acc: string[] = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc);
    else if (e.name === "route.ts") acc.push(p);
  }
  return acc;
}

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = randomBytes(32).toString("hex");
  const prevFlag = process.env.ENABLE_COMPANY_SIGNUP;
  const prevReceipt = process.env.RECEIPT_LOCAL_STORAGE_DIR;
  const receiptDir = fs.mkdtempSync(path.join(os.tmpdir(), "gf-iso-sweep-"));
  process.env.RECEIPT_LOCAL_STORAGE_DIR = receiptDir;
  process.env.ENABLE_COMPANY_SIGNUP = "1";
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  const tokenOfAccount = async (id: string) => (await signAccountToken({ accountId: id, amr: ["pwd"] })).token;
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const adminA = await fx.member(COMPANY_A, "iso-a-admin", "ADMIN");
    const clientA = await base.client.create({ data: { companyId: COMPANY_A, name: MARK + "-client" } });
    const rigA = await base.rig.create({ data: { companyId: COMPANY_A, rigCode: MARK + "-RIG", model: "m", serialNumber: MARK + "-s", status: "ACTIVE" } as never });
    const projA = await base.project.create({ data: { companyId: COMPANY_A, clientId: clientA.id, name: MARK + "-project", location: "L", startDate: new Date("2026-01-01"), status: "ACTIVE", assignedRigId: rigA.id, contractRatePerM: 11 } as never });
    const expA = await base.expense.create({ data: { companyId: COMPANY_A, date: new Date(), amount: 123, category: "FUEL", vendor: MARK + "-vendor", notes: MARK, enteredByUserId: adminA.id } as never });
    const itemA = await base.inventoryItem.create({ data: { companyId: COMPANY_A, name: MARK + "-item", sku: MARK + "-sku", category: "OTHER" } as never }).catch(() => null);
    const pool = [clientA.id, rigA.id, projA.id, expA.id, adminA.id, COMPANY_A, ...(itemA ? [itemA.id] : [])];
    const receipt = await savePrivateReceipt({ owner: adminA.id, fileName: "r.pdf", mimeType: "application/pdf", buffer: Buffer.from("%PDF-1.4 ZZSECRETA") });
    const snap = async () =>
      createHash("sha256")
        .update(
          JSON.stringify([
            await base.client.findMany({ where: { companyId: COMPANY_A }, orderBy: { id: "asc" } }),
            await base.rig.findMany({ where: { companyId: COMPANY_A }, orderBy: { id: "asc" } }),
            await base.project.findMany({ where: { companyId: COMPANY_A }, orderBy: { id: "asc" } }),
            await base.expense.findMany({ where: { companyId: COMPANY_A }, orderBy: { id: "asc" } }),
            await base.user.findMany({ where: { companyId: COMPANY_A }, orderBy: { id: "asc" } }),
            await base.inventoryItem.findMany({ where: { companyId: COMPANY_A }, orderBy: { id: "asc" } }),
            await base.auditLog.count({ where: { companyId: COMPANY_A } })
          ])
        )
        .digest("hex");
    const before = await snap();

    const nAcc = await fx.account("iso-nfounder@example.invalid");
    const createReq = new NextRequest("http://localhost/api/companies", {
      method: "POST",
      headers: { cookie: "gf_session=" + (await tokenOfAccount(nAcc.id)), "content-type": "application/json", "x-real-ip": "198.51.100.99" },
      body: JSON.stringify({ name: "Sweep N Co", ...DETAILS })
    });
    const rn = await createCompany(createReq);
    assert.equal(rn.status, 201, `company N create should succeed with the flag ON, got ${rn.status}`);
    const nMem = await base.user.findFirstOrThrow({ where: { accountId: nAcc.id } });
    const tN = await fx.token(nMem.id, true);
    await base.client.create({ data: { companyId: nMem.companyId, name: "N-own-client" } });
    const tA = await fx.token(adminA.id, true);

    const files = walk(path.join(process.cwd(), "src/app/api")).sort();
    const hits: string[] = [];
    let calls = 0;
    let ctlMarker = 0;
    for (const file of files) {
      const rel = file.slice(path.join(process.cwd(), "src/app").length).replace(/\/route\.ts$/, "");
      const dynamic = /\[[^\]]+\]/.test(rel);
      let mod: Record<string, unknown>;
      try {
        mod = (await import(file)) as Record<string, unknown>;
      } catch (e) {
        assert.fail(`import failed ${rel}: ${(e as Error).message.slice(0, 120)}`);
        return;
      }
      const methods = ["GET", "PUT", "PATCH", "DELETE", "POST"].filter((m) => typeof mod[m] === "function");
      const ids = dynamic ? pool : [""];
      for (const method of methods) {
        if (!dynamic && method !== "GET") continue;
        for (const id of ids) {
          const names = [...rel.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]);
          const url = rel.replace(/\[[^\]]+\]/g, id);
          const body = method === "GET" || method === "DELETE" ? undefined : {};
          const call = async (token: string) => {
            try {
              const res = await (mod[method] as (r: Request, c: unknown) => Promise<Response>)(
                fx.req(url, token, method, body),
                fx.params(Object.fromEntries(names.map((n) => [n, id])))
              );
              const text = await res.text().catch(() => "");
              return { status: res.status, text };
            } catch (e) {
              return { status: -1, text: String((e as Error).message) };
            }
          };
          const r = await call(tN);
          calls += 1;
          if (r.status >= 200 && r.status < 300 && (dynamic || r.text.includes(MARK))) {
            hits.push(`${method} ${url} -> ${r.status}${r.text.includes(MARK) ? " (A marker!)" : ""}`);
          } else if (r.text.includes(MARK)) {
            hits.push(`${method} ${url} -> ${r.status} body has A marker`);
          }
          if (!dynamic && method === "GET") {
            const c = await call(tA);
            if (c.text.includes(MARK)) ctlMarker += 1;
          }
        }
      }
    }
    assert.equal(hits.length, 0, `N admin leaked A data or got 2xx on A's ids:\n  ${hits.join("\n  ")}`);
    assert.ok(ctlMarker > 0, "A admin control list GETs should show the marker (else the sweep is not probing real data)");
    assert.ok(calls > 0, "sweep must call routes");

    const rcpt = (await import("../src/app/api/receipts/files/[owner]/[file]/route")).GET;
    const parts = receipt.receiptUrl.replace("/api/receipts/files/", "").split("/");
    const nr = await rcpt(fx.req(receipt.receiptUrl, tN), fx.params({ owner: parts[0], file: parts[1] }));
    const ar = await rcpt(fx.req(receipt.receiptUrl, tA), fx.params({ owner: parts[0], file: parts[1] }));
    assert.equal(nr.status, 404, `N admin on A-owned receipt should be 404, got ${nr.status}`);
    assert.equal(ar.status, 200, `A admin control on A-owned receipt should be 200, got ${ar.status}`);

    const after = await snap();
    assert.equal(after, before, "company A data must be unchanged after the sweep");
    console.log(`create-company isolation sweep passed: routes=${files.length} calls(N admin)=${calls}; A-admin control marker lists=${ctlMarker}; 0 leaks; A hash unchanged; receipt 404/200`);
  } finally {
    if (prevFlag === undefined) delete process.env.ENABLE_COMPANY_SIGNUP;
    else process.env.ENABLE_COMPANY_SIGNUP = prevFlag;
    if (prevReceipt === undefined) delete process.env.RECEIPT_LOCAL_STORAGE_DIR;
    else process.env.RECEIPT_LOCAL_STORAGE_DIR = prevReceipt;
    fs.rmSync(receiptDir, { recursive: true, force: true });
    await base.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
