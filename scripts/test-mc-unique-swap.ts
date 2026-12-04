// Sentinel F3: business uniques are per company (one email may belong to several companies; since Dec 2, 2026
// 10:18 PM one personal account per person with a membership per company). Checks:
// 1) Static: every unique on a tenant model is (companyId, x) or on the reviewed "kept" list below.
// 2) DB: the same business values can exist in two companies; a duplicate inside one company is refused.
// 3) The scoped client lifts { email } to companyId_email and finds only the current company's row.
// 4) Login is email + password on the personal Account (spec 3.1, no company code); with two usable memberships it
//    lands on the picker (an `account` session), then /api/account/switch enters either company. Every failure is
//    the same 401. (scripts/test-mc-login-account.ts covers the login in depth.)
// Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { Prisma, PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";

import { POST as switchRoute } from "../src/app/api/account/switch/route";
import { POST as login } from "../src/app/api/auth/login/route";
import { verifyAnySessionToken } from "../src/lib/auth/session";
import { NextRequest, type NextResponse } from "next/server";
import { runAsCompany } from "../src/lib/db/company-context";
import { createScopedPrisma } from "../src/lib/db/scoped-prisma";
import { assertMcTestDatabaseUrl, seedSyntheticRows } from "./lib/mc-test-db";

const A = "cmp_geofields";
const B = "cmp_mc_b";

/** Uniques on tenant models that are NOT company-prefixed, with the reason they are safe. */
const KEPT_NON_COMPANY_UNIQUES: Record<string, string> = {
  "ProjectBillingRateItem:projectId+itemCode": "keyed by a project (global cuid) that belongs to one company",
  "ProjectBillingRateItem:projectId+itemCode+effectiveFrom": "keyed by a project (global cuid) that belongs to one company (billing feed, dated rate lines)",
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

// Each attempt comes from its own client address, so a login throttle (if shipped) stays out of the way; this test
// is about the 401 semantics.
let attempt = 0;
async function postLogin(body: Record<string, unknown>) {
  attempt += 1;
  const res = await login(new Request("http://localhost/api/auth/login", {
    method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `203.0.113.${attempt}` }, body: JSON.stringify(body)
  }));
  return {
    status: res.status,
    body: (await res.json()) as { message?: string; user?: { id: string } | null; next?: string | null },
    cookie: (res as NextResponse).cookies?.get("gf_session")?.value
  };
}

async function main() {
  staticCheck();

  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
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

    // Login: email + password on the person's one Account (spec 3.1); two usable memberships -> the picker.
    const email = "same.person@example.invalid";
    const account = await base.account.create({ data: { email, firstName: "Same", surname: "Person", passwordHash: await hash("pw-same-person", 4), emailVerifiedAt: new Date() } });
    await base.user.update({ where: { id: ua.id }, data: { email, accountId: account.id, role: "OFFICE", isActive: true } });
    await base.user.update({ where: { id: ub.id }, data: { email, accountId: account.id, role: "FIELD", isActive: true } });
    const r = await postLogin({ email: "Same.Person@example.invalid ", password: "pw-same-person" });
    assert.equal(r.status, 200);
    assert.equal(r.body.user, null, "two companies: no company chosen for the person");
    assert.equal(r.body.next, "/choose-company");
    assert.equal((await verifyAnySessionToken(r.cookie!))?.typ, "account");
    const enter = async (cookie: string, membershipId: string) => {
      const res = await switchRoute(new NextRequest("http://localhost/api/account/switch", {
        method: "POST", headers: { cookie: "gf_session=" + cookie, "content-type": "application/json" }, body: JSON.stringify({ membershipId })
      }));
      return { status: res.status, cookie: (res as NextResponse).cookies?.get("gf_session")?.value };
    };
    const inB = await enter(r.cookie!, ub.id);
    assert.equal(inB.status, 200);
    const bSession = await verifyAnySessionToken(inB.cookie!);
    assert.ok(bSession?.typ === "session" && bSession.companyId === B && bSession.membershipId === ub.id, "picker -> company B's membership");
    const inA = await enter(inB.cookie!, ua.id);
    assert.equal(inA.status, 200, "switch from B to A");
    // Last company used (spec 3.1 step 3): the next login goes straight to A.
    const again = await postLogin({ email, password: "pw-same-person" });
    assert.equal(again.body.user?.id, ua.id, "the last membership used");
    const generic = { status: 401, body: { message: "Invalid email or password." } };
    const fail = async (body: Record<string, unknown>) => { const x = await postLogin(body); return { status: x.status, body: x.body }; };
    assert.deepEqual(await fail({ email, password: "pw-wrong-one" }), generic, "wrong password");
    assert.deepEqual(await fail({ email: "nobody@example.invalid", password: "pw-same-person" }), generic, "unknown email");
    assert.deepEqual(await fail({ email: "not an email", password: "pw-same-person" }), generic, "malformed email");
    // The membership's own legacy hash is not a login any more: a membership without an account cannot sign in.
    const legacy = await base.user.create({ data: { companyId: A, email: "legacy.only@example.invalid", fullName: "Legacy Only", passwordHash: await hash("pw-legacy-hash", 4), role: "OFFICE" } });
    assert.deepEqual(await fail({ email: legacy.email, password: "pw-legacy-hash" }), generic, "no account: no login");
    // Removed membership: the other company is untouched (one usable membership -> straight in).
    await base.user.update({ where: { id: ua.id }, data: { status: "REMOVED" } });
    assert.equal((await postLogin({ email, password: "pw-same-person" })).body.user?.id, ub.id, "only B is left");
    await base.user.update({ where: { id: ua.id }, data: { status: "ACTIVE" } });
    await base.account.update({ where: { id: account.id }, data: { disabledAt: new Date() } });
    assert.deepEqual(await fail({ email, password: "pw-same-person" }), generic, "disabled account");
    await base.account.update({ where: { id: account.id }, data: { disabledAt: null, passwordHash: null } });
    assert.deepEqual(await fail({ email, password: "pw-same-person" }), generic, "Google-only account (no password)");
    await base.account.update({ where: { id: account.id }, data: { passwordHash: await hash("pw-same-person", 4), lastMembershipId: null } });
    await base.company.update({ where: { id: B }, data: { status: "SUSPENDED" } });
    assert.equal((await postLogin({ email, password: "pw-same-person" })).body.user?.id, ua.id, "non-ACTIVE company is not entered (lock states come later)");

    console.log("test-mc-unique-swap: OK (12 per-company uniques, kept list, scoped lift, email login onto one account with two memberships, picker, switch)");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
