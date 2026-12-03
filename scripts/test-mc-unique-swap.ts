// Sentinel F3: business uniques are per company (Jason, 2 Dec 2026 12:45 CST: login = company code + email +
// password; one email may belong to several companies). Checks:
// 1) Static: every unique on a tenant model is (companyId, x) or on the reviewed "kept" list below.
// 2) DB: the same business values can exist in two companies; a duplicate inside one company is refused.
// 3) The scoped client lifts { email } to companyId_email and finds only the current company's row.
// 4) Login resolves the company code first, then (companyId, email) to the membership, and checks the password of
//    its personal Account (one account, two companies); every failure is the same 401.
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { Prisma, PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";

import { POST as login } from "../src/app/api/auth/login/route";
import { runAsCompany } from "../src/lib/db/company-context";
import { createScopedPrisma } from "../src/lib/db/scoped-prisma";
import { assertMcTestDatabaseUrl, seedSyntheticRows } from "./lib/mc-test-db";

const A = "cmp_geofields";
const B = "cmp_mc_b";

/** Uniques on tenant models that are NOT company-prefixed, with the reason they are safe. */
const KEPT_NON_COMPANY_UNIQUES: Record<string, string> = {
  "ProjectBillingRateItem:projectId+itemCode": "keyed by a project (global cuid) that belongs to one company",
  "OfflineDrillingSubmission:userId+key (pk)": "keyed by a user (global cuid) that belongs to one company",
  "ProjectOperatingCostDraft:planId+costDate": "keyed by a plan (global cuid)",
  "ProjectOperatingCostDraft:projectId+employeeId+costDate": "keyed by project/employee (global cuids)",
  "ProjectOperatingCostCorrection:expenseId": "one-to-one with an expense (global cuid)",
  "InventoryMovement:reversalOfId": "one-to-one with the reversed movement (global cuid)",
  "InventoryUsageRequestBatchLine:batchId+itemId": "keyed by a batch (global cuid)",
  "SafetyIncident:reportedById+submissionKey": "idempotency key per reporting user (global cuid)",
  "UserInvite:tokenHash": "SHA-256 of a 32-byte random token: globally unique by construction (spec 1, 3.3)",
  "JoinLink:tokenHash": "SHA-256 of a 32-byte random token: globally unique by construction (spec 1, 3.3)"
};

/** (table, column) pairs that were global before this change and are (companyId, column) now. */
const SWAPPED: Array<[string, string]> = [
  ["User", "email"], ["Client", "name"], ["ProjectInvoice", "invoiceNumber"], ["Rig", "rigCode"], ["Rig", "serialNumber"],
  ["Mechanic", "email"], ["MaintenanceRequest", "requestCode"], ["InventorySupplier", "name"], ["InventoryLocation", "name"],
  ["InventoryItem", "sku"], ["AlertCenterState", "alertKey"], ["AppSetting", "key"]
];

function staticCheck() {
  const found: string[] = [];
  for (const m of Prisma.dmmf.datamodel.models) {
    if (!m.fields.some((f) => f.name === "companyId")) continue;
    const keys = [
      ...m.fields.filter((f) => f.isUnique || f.isId).map((f) => ({ fields: [f.name], pk: f.isId })),
      ...m.uniqueFields.map((fields) => ({ fields, pk: false })),
      ...(m.primaryKey ? [{ fields: m.primaryKey.fields, pk: true }] : [])
    ];
    for (const k of keys) {
      if (k.fields[0] === "companyId") continue;
      if (k.fields.length === 1 && k.fields[0] === "id") continue; // cuid primary keys are global by construction
      found.push(`${m.name}:${k.fields.join("+")}${k.pk ? " (pk)" : ""}`);
    }
    for (const [table, col] of SWAPPED.filter(([t]) => t === m.name)) {
      const compound = [...m.uniqueFields, ...(m.primaryKey ? [m.primaryKey.fields] : [])].some((f) => f.join("+") === `companyId+${col}`);
      assert.ok(compound, `${table}.${col} is unique per company`);
    }
  }
  assert.deepEqual(found.sort(), Object.keys(KEPT_NON_COMPANY_UNIQUES).sort(), "non-company uniques on tenant models are only the reviewed ones");
}

// The login throttle (5 misses per code+email+IP) would answer 429 in the middle of these cases; this test is
// about the 401 semantics, so each attempt starts with an empty throttle (scripts/test-mc-login-throttle.ts
// covers the throttle).
let clearThrottle: () => Promise<unknown> = async () => undefined;

async function postLogin(body: Record<string, unknown>) {
  await clearThrottle();
  const res = await login(new Request("http://localhost/api/auth/login", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }));
  return { status: res.status, body: (await res.json()) as { message?: string; user?: { id: string } } };
}

async function main() {
  staticCheck();

  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  clearThrottle = () => base.loginThrottle.deleteMany();
  try {
    assert.equal(await base.user.count(), 0, "start with an empty disposable database");
    await base.$executeRawUnsafe(`INSERT INTO "Company" (id, name, code, status, "blobPrefix", "updatedAt") VALUES ($1, 'MC Test B', 'mc-test-b', 'ACTIVE', 'c/' || $1 || '/', now())`, B);
    await seedSyntheticRows(base, { companyId: A, prefix: "uqa", skipTables: ["Role"] });
    await seedSyntheticRows(base, { companyId: B, prefix: "uqb", skipTables: ["Role"] });

    // DB shape: new composite uniques exist, old global ones are gone, AppSetting PK is (companyId, key).
    const indexes = new Set((await base.$queryRawUnsafe<Array<{ indexname: string }>>(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public'`)).map((r) => r.indexname));
    for (const [table, col] of SWAPPED) {
      if (table === "AppSetting") continue;
      assert.ok(indexes.has(`${table}_companyId_${col}_key`), `${table}_companyId_${col}_key exists`);
      assert.ok(!indexes.has(`${table}_${col}_key`), `${table}_${col}_key is gone`);
    }
    assert.ok(!indexes.has("AppSetting_companyId_key_key"));
    const pk = await base.$queryRawUnsafe<Array<{ cols: string[] }>>(
      `SELECT array_agg(a.attname::text ORDER BY k.o) AS cols FROM pg_constraint c, unnest(c.conkey) WITH ORDINALITY k(n, o), pg_attribute a WHERE c.conname = 'AppSetting_pkey' AND a.attrelid = c.conrelid AND a.attnum = k.n`
    );
    assert.deepEqual(pk[0].cols, ["companyId", "key"]);

    // Same values in both companies are allowed; a duplicate inside one company is refused (23505).
    for (const [table, col] of SWAPPED) {
      for (const company of [A, B]) {
        const n = await base.$executeRawUnsafe(
          `UPDATE "${table}" t SET "${col}" = 'shared-' || s.rn FROM (SELECT ctid AS c, row_number() OVER (ORDER BY ctid) AS rn FROM "${table}" WHERE "companyId" = $1) s WHERE t.ctid = s.c`,
          company
        );
        assert.ok(n >= 2, `${table}: at least two rows per company`);
      }
      const shared = await base.$queryRawUnsafe<Array<{ n: bigint }>>(`SELECT count(DISTINCT "companyId") AS n FROM "${table}" WHERE "${col}" = 'shared-1'`);
      assert.equal(Number(shared[0].n), 2, `${table}.${col}: the same value lives in both companies`);
      await assert.rejects(
        base.$executeRawUnsafe(`UPDATE "${table}" SET "${col}" = 'shared-1' WHERE "companyId" = $1 AND "${col}" = 'shared-2'`, A),
        (e: unknown) => /23505|Unique constraint/.test(String(e)),
        `${table}.${col}: duplicate inside one company is refused`
      );
    }

    // Prisma compound unique and the scoped client's { email } lift.
    const [ua, ub] = await Promise.all([
      base.user.findUniqueOrThrow({ where: { companyId_email: { companyId: A, email: "shared-1" } } }),
      base.user.findUniqueOrThrow({ where: { companyId_email: { companyId: B, email: "shared-1" } } })
    ]);
    assert.notEqual(ua.id, ub.id);
    const db = createScopedPrisma(base);
    assert.equal((await runAsCompany(B, async () => await db.user.findUniqueOrThrow({ where: { email: "shared-1" } as never }))).id, ub.id);
    assert.equal((await runAsCompany(A, async () => await db.inventoryItem.findUniqueOrThrow({ where: { sku: "shared-2" } as never }))).companyId, A);
    assert.equal((await runAsCompany(A, async () => await db.appSetting.findUniqueOrThrow({ where: { key: "shared-1" } as never }))).companyId, A);

    // Login: company code first, then (companyId, email) picks the membership; the password is the person's one
    // Account (spec 3.1: one account, memberships in several companies). Synthetic passwords only.
    const email = "same.person@example.invalid";
    const account = await base.account.create({ data: { email, firstName: "Same", surname: "Person", passwordHash: await hash("pw-same-person", 4), emailVerifiedAt: new Date() } });
    await base.user.update({ where: { id: ua.id }, data: { email, accountId: account.id, role: "OFFICE", isActive: true } });
    await base.user.update({ where: { id: ub.id }, data: { email, accountId: account.id, role: "FIELD", isActive: true } });
    let r = await postLogin({ companyCode: "geofields", email: "Same.Person@example.invalid ", password: "pw-same-person" });
    assert.equal(r.status, 200);
    assert.equal(r.body.user?.id, ua.id);
    r = await postLogin({ companyCode: "  MC-Test-B ", email, password: "pw-same-person" });
    assert.equal(r.status, 200);
    assert.equal(r.body.user?.id, ub.id, "the code picks company B's membership of the same account");
    const generic = { status: 401, body: { message: "Invalid company code, email or password." } };
    // Scout F2: the code is required. Missing, empty, whitespace-only or non-string codes fail exactly like an
    // unknown code, even with the right password (no fallback to "geofields").
    for (const companyCode of [undefined, "", "   ", "\t\n", 123, null, true, ["geofields"], { code: "geofields" }]) {
      const body = companyCode === undefined ? { email, password: "pw-same-person" } : { companyCode, email, password: "pw-same-person" };
      assert.deepEqual(await postLogin(body), generic, `code ${JSON.stringify(companyCode)}`);
    }
    // Same dummy-hash work as an unknown company (a missing code must not answer measurably faster).
    const timed = async (body: Record<string, unknown>) => {
      const ms: number[] = [];
      for (let i = 0; i < 5; i += 1) {
        const t = performance.now();
        assert.equal((await postLogin(body)).status, 401);
        ms.push(performance.now() - t);
      }
      return ms.sort((x, y) => x - y)[2];
    };
    await postLogin({ companyCode: "no-such-co", email, password: "warm-up" }); // warm-up
    const unknownCo = await timed({ companyCode: "no-such-co", email, password: "pw-same-person" });
    const noCode = await timed({ email, password: "pw-same-person" });
    const blankCode = await timed({ companyCode: "  ", email, password: "pw-same-person" });
    assert.ok(unknownCo > 10, `dummy compare runs for an unknown company (${unknownCo.toFixed(1)} ms)`);
    for (const [label, t] of [["missing", noCode], ["blank", blankCode]] as const) {
      assert.ok(t > unknownCo * 0.5, `${label} code takes the dummy-compare path (${t.toFixed(1)} vs ${unknownCo.toFixed(1)} ms)`);
    }
    assert.deepEqual(await postLogin({ companyCode: "mc-test-b", email, password: "pw-wrong-one" }), generic, "wrong password");
    assert.deepEqual(await postLogin({ companyCode: "no-such-co", email, password: "pw-same-person" }), generic);
    assert.deepEqual(await postLogin({ companyCode: "x", email, password: "pw-same-person" }), generic);
    // The membership's own legacy hash is not a login any more: a membership without an account cannot sign in.
    const legacy = await base.user.create({ data: { companyId: A, email: "legacy.only@example.invalid", fullName: "Legacy Only", passwordHash: await hash("pw-legacy-hash", 4), role: "OFFICE" } });
    assert.deepEqual(await postLogin({ companyCode: "geofields", email: legacy.email, password: "pw-legacy-hash" }), generic, "no account: no login");
    // Removed membership, disabled account, Google-only account: the same 401.
    await base.user.update({ where: { id: ub.id }, data: { status: "REMOVED" } });
    assert.deepEqual(await postLogin({ companyCode: "mc-test-b", email, password: "pw-same-person" }), generic, "removed membership");
    assert.equal((await postLogin({ companyCode: "geofields", email, password: "pw-same-person" })).status, 200, "the other company is untouched");
    await base.user.update({ where: { id: ub.id }, data: { status: "ACTIVE" } });
    await base.account.update({ where: { id: account.id }, data: { disabledAt: new Date() } });
    assert.deepEqual(await postLogin({ companyCode: "geofields", email, password: "pw-same-person" }), generic, "disabled account");
    await base.account.update({ where: { id: account.id }, data: { disabledAt: null, passwordHash: null } });
    assert.deepEqual(await postLogin({ companyCode: "geofields", email, password: "pw-same-person" }), generic, "Google-only account (no password)");
    await base.account.update({ where: { id: account.id }, data: { passwordHash: await hash("pw-same-person", 4) } });
    await base.company.update({ where: { id: B }, data: { status: "SUSPENDED" } });
    assert.deepEqual(await postLogin({ companyCode: "mc-test-b", email, password: "pw-same-person" }), generic, "non-ACTIVE company: no login (phase 3 adds lock handling)");

    console.log("test-mc-unique-swap: OK (12 per-company uniques, kept list, scoped lift, login by company code onto one account with two memberships)");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
