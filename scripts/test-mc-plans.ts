// Plan/trial/pilot/read-only lock (flag ON in-process). Trial start, one extension, read-only blocks writes but
// allows reads, rig cap, request invoice + platform mark-paid, GeoFields pilot default, suspended stays refused.
// Local disposable Postgres, synthetic data only. ENABLE_COMPANY_PLANS is restored afterward.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";

import { GET as getPlans } from "../src/app/api/plans/route";
import { POST as startTrialRoute } from "../src/app/api/plans/start-trial/route";
import { POST as extendTrialRoute } from "../src/app/api/plans/extend-trial/route";
import { POST as requestInvoiceRoute } from "../src/app/api/plans/request-invoice/route";
import { GET as listInvoices } from "../src/app/api/platform/invoice-requests/route";
import { POST as billingAction } from "../src/app/api/platform/companies/[companyId]/billing/route";
import { POST as createClient } from "../src/app/api/clients/route";
import { GET as listClients } from "../src/app/api/clients/route";
import { POST as createRig } from "../src/app/api/rigs/route";
import { isCompanyPlansEnabled } from "../src/lib/feature-flags";
import { GEOFIELDS_COMPANY_ID, GEOFIELDS_PILOT_ENDS_AT } from "../src/lib/plans/access";
import { loadCompanyPlan } from "../src/lib/plans/company-plans";
import { resolveActiveSessionToken } from "../src/lib/auth/active-session";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = randomBytes(32).toString("hex");
  const prev = process.env.ENABLE_COMPANY_PLANS;
  delete process.env.ENABLE_COMPANY_PLANS;
  assert.equal(isCompanyPlansEnabled(), false);
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const acme = await fx.company("cmp_pl_acme", "Plans Acme");
    const admin = await fx.member(acme, "pl-admin", "ADMIN");
    const platform = await fx.account("platform-ops@example.invalid");
    process.env.PLATFORM_ADMIN_ACCOUNT_IDS = platform.id;

    const off = await getPlans(fx.req("/api/plans", await fx.token(admin.id)));
    assert.equal(off.status, 404, "flag OFF is 404");

    process.env.ENABLE_COMPANY_PLANS = "1";
    assert.equal(isCompanyPlansEnabled(), true);

    const tAdmin = await fx.token(admin.id);
    const loaded = await getPlans(fx.req("/api/plans", tAdmin));
    assert.equal(loaded.status, 200, await loaded.clone().text());
    const body = await loaded.json();
    assert.equal(body.data.access.kind, "sandbox");

    const startBiz = await startTrialRoute(fx.req("/api/plans/start-trial", tAdmin, "POST", { planCode: "business", interval: "monthly" }));
    assert.equal(startBiz.status, 400);

    const started = await startTrialRoute(fx.req("/api/plans/start-trial", tAdmin, "POST", { planCode: "starter", interval: "monthly" }));
    assert.equal(started.status, 201, await started.clone().text());
    const afterStart = await loadCompanyPlan(acme);
    assert.equal(afterStart.planCode, "starter");
    assert.ok(afterStart.trialEndsAt);

    const extend1 = await extendTrialRoute(fx.req("/api/plans/extend-trial", tAdmin, "POST", {}));
    assert.equal(extend1.status, 200, await extend1.clone().text());
    const extend2 = await extendTrialRoute(fx.req("/api/plans/extend-trial", tAdmin, "POST", {}));
    assert.equal(extend2.status, 400, "only one extension");

    // Expire the trial and check read-only: GET clients works, POST drill-report does not, POST clients (setup) also blocked in read-only.
    await base.company.update({ where: { id: acme }, data: { trialEndsAt: new Date("2020-01-01T00:00:00.000Z") } });
    const listed = await listClients(fx.req("/api/clients", tAdmin));
    assert.equal(listed.status, 200, "reads still work after expiry: " + (await listed.clone().text()));
    const write = await createClient(fx.req("/api/clients", tAdmin, "POST", { name: "Should fail" }));
    assert.equal(write.status, 403);
    const writeBody = await write.json();
    assert.equal(writeBody.code, "upgrade_required");

    const invoice = await requestInvoiceRoute(fx.req("/api/plans/request-invoice", tAdmin, "POST", { planCode: "starter", interval: "monthly" }));
    assert.equal(invoice.status, 201, await invoice.clone().text());

    const tPlatform = await (async () => {
      // platform list uses an account session, not a company session
      const { signAccountToken } = await import("../src/lib/auth/session");
      return (await signAccountToken({ accountId: platform.id, amr: ["pwd"] })).token;
    })();
    const list = await listInvoices(new NextRequest("http://localhost/api/platform/invoice-requests", { headers: { cookie: "gf_session=" + tPlatform } }));
    assert.equal(list.status, 200, await list.clone().text());
    const listedInv = await list.json();
    assert.equal(listedInv.data.length, 1);
    assert.equal(listedInv.data[0].companyId, acme);

    const outsider = await listInvoices(fx.req("/api/platform/invoice-requests", tAdmin));
    assert.equal(outsider.status, 404, "non-platform admins do not see the internal list");

    const paid = await billingAction(
      new NextRequest("http://localhost/api/platform/companies/" + acme + "/billing", {
        method: "POST",
        headers: { cookie: "gf_session=" + tPlatform, "content-type": "application/json" },
        body: JSON.stringify({ action: "mark_paid" })
      }),
      { params: Promise.resolve({ companyId: acme }) }
    );
    assert.equal(paid.status, 200, await paid.clone().text());
    const afterPaid = await loadCompanyPlan(acme);
    assert.ok(afterPaid.paidAt);
    const writeAgain = await createClient(fx.req("/api/clients", tAdmin, "POST", { name: "After pay" }));
    assert.equal(writeAgain.status, 201, "mark-paid unlocks writes " + (await writeAgain.clone().text()));

    // Rig cap on Starter (3): already 0, add 3 ok, 4th refused.
    for (let i = 1; i <= 3; i += 1) {
      const r = await createRig(fx.req("/api/rigs", tAdmin, "POST", { rigCode: `PL-${i}`, model: "m", serialNumber: `s${i}` }));
      assert.equal(r.status, 201, `rig ${i}: ` + (await r.clone().text()));
    }
    const over = await createRig(fx.req("/api/rigs", tAdmin, "POST", { rigCode: "PL-4", model: "m", serialNumber: "s4" }));
    assert.equal(over.status, 403);
    assert.equal((await over.json()).code, "rig_cap");

    // GeoFields pilot default when the flag is on.
    const geo = await loadCompanyPlan(COMPANY_A);
    assert.equal(geo.id, GEOFIELDS_COMPANY_ID);
    assert.equal(geo.planCode, "pilot");
    assert.equal(geo.pilotEndsAt?.toISOString(), GEOFIELDS_PILOT_ENDS_AT.toISOString());

    // Suspended stays refused (session + mark-paid).
    await base.company.update({ where: { id: acme }, data: { status: "SUSPENDED", lockedReason: "MANUAL", lockedAt: new Date() } });
    const session = await resolveActiveSessionToken(tAdmin);
    assert.equal(session.status, "company_inactive");
    const refusePay = await billingAction(
      new NextRequest("http://localhost/api/platform/companies/" + acme + "/billing", {
        method: "POST",
        headers: { cookie: "gf_session=" + tPlatform, "content-type": "application/json" },
        body: JSON.stringify({ action: "mark_paid" })
      }),
      { params: Promise.resolve({ companyId: acme }) }
    );
    assert.equal(refusePay.status, 400);
    assert.equal((await base.company.findUniqueOrThrow({ where: { id: acme } })).status, "SUSPENDED");
  } finally {
    if (prev === undefined) delete process.env.ENABLE_COMPANY_PLANS;
    else process.env.ENABLE_COMPANY_PLANS = prev;
    delete process.env.PLATFORM_ADMIN_ACCOUNT_IDS;
    await base.$disconnect();
  }
  console.log("plans passed: flag 404, trial + one extension, read-only, invoice + mark-paid, rig cap, GeoFields pilot default, suspended stays refused");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
