// Plan/trial/pilot/read-only lock (flag ON in-process). Trial start, one extension, read-only blocks writes but
// allows reads, rig cap, request invoice + platform mark-paid, company #1 pilot default, suspended stays refused, unsuspend restores the plan lock.
// Local disposable Postgres, synthetic data only. ENABLE_COMPANY_PLANS is restored afterward.
// Runnable when the Prisma client is generated from this worktree's schema (`npx prisma generate` in the plans worktree).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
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
import { POST as createSafetyIncident } from "../src/app/api/safety-incidents/route";
import { POST as createCopilotThread } from "../src/app/api/ai/copilot/threads/route";
import { POST as extractReceipt } from "../src/app/api/inventory/receipt-intake/extract/route";
import { isCompanyPlansEnabled } from "../src/lib/feature-flags";
import { GEOFIELDS_COMPANY_ID, GEOFIELDS_PILOT_ENDS_AT } from "../src/lib/plans/access";
import { loadCompanyPlan } from "../src/lib/plans/company-plans";
import { resolveActiveSessionToken } from "../src/lib/auth/active-session";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { suspendCompany } from "./lib/suspend-company";
import { unsuspendCompany } from "./lib/unsuspend-company";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";
import { invoiceRequestThrottleKeys, reserveInvoiceRequest } from "../src/lib/db/login-throttle";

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
    await base.account.update({ where: { id: platform.id }, data: { totpEnrolledAt: new Date() } });
    const { signAccountToken } = await import("../src/lib/auth/session");
    const tPlatformPwd = (await signAccountToken({ accountId: platform.id, amr: ["pwd"] })).token;
    const tPlatform = (await signAccountToken({ accountId: platform.id, amr: ["pwd", "totp"] })).token;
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

    const extendByAdmin = await extendTrialRoute(fx.req("/api/plans/extend-trial", tAdmin, "POST", { companyId: acme }));
    assert.equal(extendByAdmin.status, 404, "extend-trial is platform-admin only: " + (await extendByAdmin.clone().text()));
    const extend1 = await extendTrialRoute(
      new NextRequest("http://localhost/api/plans/extend-trial", {
        method: "POST",
        headers: { cookie: "gf_session=" + tPlatform, "content-type": "application/json" },
        body: JSON.stringify({ companyId: acme })
      })
    );
    assert.equal(extend1.status, 200, await extend1.clone().text());
    const extend2 = await extendTrialRoute(
      new NextRequest("http://localhost/api/plans/extend-trial", {
        method: "POST",
        headers: { cookie: "gf_session=" + tPlatform, "content-type": "application/json" },
        body: JSON.stringify({ companyId: acme })
      })
    );
    assert.equal(extend2.status, 400, "only one extension");

    // Expire the trial and check read-only: GET clients works, POST drill-report does not, POST clients (setup) also blocked in read-only.
    await base.company.update({ where: { id: acme }, data: { trialEndsAt: new Date("2020-01-01T00:00:00.000Z") } });
    const listed = await listClients(fx.req("/api/clients", tAdmin));
    assert.equal(listed.status, 200, "reads still work after expiry: " + (await listed.clone().text()));
    const write = await createClient(fx.req("/api/clients", tAdmin, "POST", { name: "Should fail" }));
    assert.equal(write.status, 403);
    const writeBody = await write.json();
    assert.equal(writeBody.code, "upgrade_required");

    const safety = await createSafetyIncident(fx.req("/api/safety-incidents", tAdmin, "POST", { title: "Should be refused" }));
    assert.equal(safety.status, 403, "safety writes must honor the plan lock: " + (await safety.clone().text()));
    assert.equal((await safety.json()).code, "upgrade_required");
    const copilot = await createCopilotThread(fx.req("/api/ai/copilot/threads", tAdmin, "POST", { title: "Should be refused" }));
    assert.equal(copilot.status, 403, "copilot writes must honor the plan lock: " + (await copilot.clone().text()));
    assert.equal((await copilot.json()).code, "upgrade_required");
    const extract = await extractReceipt(fx.req("/api/inventory/receipt-intake/extract", tAdmin, "POST", {}));
    assert.equal(extract.status, 403);
    const extractBody = await extract.json();
    assert.equal(extractBody.code, "upgrade_required", "receipt-intake 403 must include the plan code: " + JSON.stringify(extractBody));

    const restart = await startTrialRoute(fx.req("/api/plans/start-trial", tAdmin, "POST", { planCode: "starter", interval: "monthly" }));
    assert.equal(restart.status, 400, "only one self-serve trial per company: " + (await restart.clone().text()));

    const invoice = await requestInvoiceRoute(fx.req("/api/plans/request-invoice", tAdmin, "POST", { planCode: "starter", interval: "monthly" }));
    assert.equal(invoice.status, 201, await invoice.clone().text());
    const invoice2 = await requestInvoiceRoute(fx.req("/api/plans/request-invoice", tAdmin, "POST", { planCode: "professional", interval: "annual" }));
    assert.equal(invoice2.status, 409, "one open invoice request per company: " + (await invoice2.clone().text()));
    for (let i = 0; i < 5; i += 1) {
      const again = await requestInvoiceRoute(fx.req("/api/plans/request-invoice", tAdmin, "POST", { planCode: "professional", interval: "annual" }));
      assert.equal(again.status, 409, "repeat open-request refusals stay 409: " + (await again.clone().text()));
    }
    await base.invoiceRequest.updateMany({ where: { companyId: acme, status: "open" }, data: { status: "paid" } });
    const after409s = await requestInvoiceRoute(fx.req("/api/plans/request-invoice", tAdmin, "POST", { planCode: "professional", interval: "annual" }));
    assert.equal(after409s.status, 201, "409 refusals must not consume invoice throttle slots: " + (await after409s.clone().text()));
    const mine = await (await import("../src/app/api/plans/request-invoice/route")).GET(fx.req("/api/plans/request-invoice", tAdmin));
    assert.equal(mine.status, 200, await mine.clone().text());
    const mineBody = await mine.json();
    assert.equal(mineBody.data.length, 2, "settings lists the resolved request and the new open one");
    assert.equal(mineBody.data[0].status, "open");
    assert.equal(mineBody.data[0].planCode, "professional");
    assert.equal(mineBody.data[1].status, "paid");
    assert.equal(mineBody.data[1].planCode, "starter");
    const keys = invoiceRequestThrottleKeys({ companyId: acme, ip: "203.0.113.9" });
    let allowed = 0;
    while (allowed < 20 && (await reserveInvoiceRequest(keys))) allowed += 1;
    assert.ok(allowed >= 1 && allowed <= 5, "invoice request throttle caps attempts per company");
    assert.equal(await reserveInvoiceRequest(keys), false);

    const pwdOnly = await listInvoices(new NextRequest("http://localhost/api/platform/invoice-requests", { headers: { cookie: "gf_session=" + tPlatformPwd } }));
    assert.equal(pwdOnly.status, 403, "platform admins need TOTP in the session: " + (await pwdOnly.clone().text()));
    assert.equal((await pwdOnly.json()).code, "2FA_REQUIRED");
    const list = await listInvoices(new NextRequest("http://localhost/api/platform/invoice-requests", { headers: { cookie: "gf_session=" + tPlatform } }));
    assert.equal(list.status, 200, await list.clone().text());
    const listedInv = await list.json();
    assert.equal(listedInv.data.length, 1);
    assert.equal(listedInv.data[0].companyId, acme);
    assert.equal("companyPlanCode" in listedInv.data[0], true, "the board needs companyPlanCode to show the ex-pilot plan picker");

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
    const paidAudit = await base.auditLog.findFirst({ where: { companyId: acme, action: "mark_paid" }, orderBy: { createdAt: "desc" } });
    assert.equal(JSON.parse(paidAudit?.afterValueJson ?? "{}").platformAccountId, platform.id, "mark-paid records the acting platform admin account id");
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

    // mark-paid refuses OFFBOARDING / DELETED.
    const gone = await fx.company("cmp_pl_gone", "Gone Co");
    await base.company.update({ where: { id: gone }, data: { status: "OFFBOARDING" } });
    const refuseOff = await billingAction(
      new NextRequest("http://localhost/api/platform/companies/" + gone + "/billing", {
        method: "POST",
        headers: { cookie: "gf_session=" + tPlatform, "content-type": "application/json" },
        body: JSON.stringify({ action: "mark_paid" })
      }),
      { params: Promise.resolve({ companyId: gone }) }
    );
    assert.equal(refuseOff.status, 400, await refuseOff.clone().text());
    assert.match(await refuseOff.clone().text(), /offboarding/i);
    assert.equal((await base.company.findUniqueOrThrow({ where: { id: gone } })).status, "OFFBOARDING");
    await base.company.update({ where: { id: gone }, data: { status: "DELETED" } });
    const refuseDel = await billingAction(
      new NextRequest("http://localhost/api/platform/companies/" + gone + "/billing", {
        method: "POST",
        headers: { cookie: "gf_session=" + tPlatform, "content-type": "application/json" },
        body: JSON.stringify({ action: "mark_paid" })
      }),
      { params: Promise.resolve({ companyId: gone }) }
    );
    assert.equal(refuseDel.status, 400, await refuseDel.clone().text());
    assert.match(await refuseDel.clone().text(), /deleted/i);

    // Race: a suspend that holds the row must win over a concurrent mark-paid (status stays SUSPENDED).
    const raced = await fx.company("cmp_pl_race", "Race Co");
    const locker = base.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Company" WHERE id = ${raced} FOR UPDATE`;
      await new Promise((resolve) => setTimeout(resolve, 200));
      await tx.company.update({ where: { id: raced }, data: { status: "SUSPENDED", lockedReason: "MANUAL", lockedAt: new Date() } });
    });
    const payer = (async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      return billingAction(
        new NextRequest("http://localhost/api/platform/companies/" + raced + "/billing", {
          method: "POST",
          headers: { cookie: "gf_session=" + tPlatform, "content-type": "application/json" },
          body: JSON.stringify({ action: "mark_paid" })
        }),
        { params: Promise.resolve({ companyId: raced }) }
      );
    })();
    const [, payRes] = await Promise.all([locker, payer]);
    assert.equal(payRes.status, 400, await payRes.clone().text());
    assert.equal((await base.company.findUniqueOrThrow({ where: { id: raced } })).status, "SUSPENDED");

    // Company #1 pilot default when the flag is on.
    const geo = await loadCompanyPlan(COMPANY_A);
    assert.equal(geo.id, GEOFIELDS_COMPANY_ID);
    assert.equal(geo.planCode, "pilot");
    assert.equal(geo.pilotEndsAt?.toISOString(), GEOFIELDS_PILOT_ENDS_AT.toISOString());

    // Dry-run mark-company-paid validates --plan the same way as a real run (ex-pilot).
    const markPaidCli = (extra: string[]) =>
      spawnSync(process.execPath, ["--import", "tsx", "scripts/mark-company-paid.ts", "--company", COMPANY_A, ...extra], {
        cwd: process.cwd(),
        env: process.env,
        encoding: "utf8"
      });
    const dryMissing = markPaidCli([]);
    assert.notEqual(dryMissing.status, 0, "dry-run must refuse a missing --plan on an ex-pilot company: " + (dryMissing.stderr || dryMissing.stdout));
    assert.match(dryMissing.stderr || dryMissing.stdout, /explicit paid plan|starter, professional, or business/i);
    const dryPilot = markPaidCli(["--plan", "pilot"]);
    assert.notEqual(dryPilot.status, 0, "dry-run must refuse --plan pilot: " + (dryPilot.stderr || dryPilot.stdout));
    const dryUnknown = markPaidCli(["--plan", "no-such-plan"]);
    assert.notEqual(dryUnknown.status, 0, "dry-run must refuse an unknown --plan: " + (dryUnknown.stderr || dryUnknown.stdout));
    const dryOk = markPaidCli(["--plan", "starter"]);
    assert.equal(dryOk.status, 0, dryOk.stderr || dryOk.stdout);
    assert.match(dryOk.stdout, /DRY RUN/);
    assert.equal((await loadCompanyPlan(COMPANY_A)).paidAt, null, "a validating dry-run must not mark the company paid");
    assert.equal((await loadCompanyPlan(COMPANY_A)).planCode, "pilot");

    // Ex-pilot mark-paid needs an explicit paid plan and must not leave planCode "pilot".
    const geoMissing = await billingAction(
      new NextRequest("http://localhost/api/platform/companies/" + COMPANY_A + "/billing", {
        method: "POST",
        headers: { cookie: "gf_session=" + tPlatform, "content-type": "application/json" },
        body: JSON.stringify({ action: "mark_paid" })
      }),
      { params: Promise.resolve({ companyId: COMPANY_A }) }
    );
    assert.equal(geoMissing.status, 400, await geoMissing.clone().text());
    assert.match(await geoMissing.clone().text(), /explicit paid plan|starter, professional, or business/i);
    assert.equal((await loadCompanyPlan(COMPANY_A)).planCode, "pilot");
    assert.equal((await loadCompanyPlan(COMPANY_A)).paidAt, null);
    const geoPilotCode = await billingAction(
      new NextRequest("http://localhost/api/platform/companies/" + COMPANY_A + "/billing", {
        method: "POST",
        headers: { cookie: "gf_session=" + tPlatform, "content-type": "application/json" },
        body: JSON.stringify({ action: "mark_paid", planCode: "pilot" })
      }),
      { params: Promise.resolve({ companyId: COMPANY_A }) }
    );
    assert.equal(geoPilotCode.status, 400, await geoPilotCode.clone().text());
    assert.equal((await loadCompanyPlan(COMPANY_A)).planCode, "pilot");
    const geoOk = await billingAction(
      new NextRequest("http://localhost/api/platform/companies/" + COMPANY_A + "/billing", {
        method: "POST",
        headers: { cookie: "gf_session=" + tPlatform, "content-type": "application/json" },
        body: JSON.stringify({ action: "mark_paid", planCode: "professional" })
      }),
      { params: Promise.resolve({ companyId: COMPANY_A }) }
    );
    assert.equal(geoOk.status, 200, await geoOk.clone().text());
    const geoAfter = await loadCompanyPlan(COMPANY_A);
    assert.equal(geoAfter.planCode, "professional");
    assert.ok(geoAfter.paidAt);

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

    // Unsuspend of a paid+suspended company restores sessions and leaves it writable (still paid).
    const restoredPaid = await unsuspendCompany(base, { company: acme, reason: "restore paid company", apply: true, force: false });
    assert.equal(restoredPaid.lockedReason, null);
    const paidRow = await base.company.findUniqueOrThrow({ where: { id: acme } });
    assert.equal(paidRow.status, "ACTIVE");
    assert.equal(paidRow.lockedReason, null);
    assert.ok(paidRow.paidAt);
    assert.equal((await resolveActiveSessionToken(tAdmin)).status, "active");
    const writePaid = await createClient(fx.req("/api/clients", tAdmin, "POST", { name: "Restored Client" }));
    assert.equal(writePaid.status, 201, "unsuspend of a paid company unlocks writes " + (await writePaid.clone().text()));

    // Unpaid (plan lock) + suspend + unsuspend: sessions work again, writes stay read-only, mark-paid does not unsuspend mid-flight.
    // Clear leftover trial dates so this is a payment lapse, not a trial expiry (F-PL11).
    await base.company.update({ where: { id: acme }, data: { trialStartedAt: null, trialEndsAt: null, trialExtensionUsedAt: null } });
    const lapse = await billingAction(
      new NextRequest("http://localhost/api/platform/companies/" + acme + "/billing", {
        method: "POST",
        headers: { cookie: "gf_session=" + tPlatform, "content-type": "application/json" },
        body: JSON.stringify({ action: "mark_unpaid" })
      }),
      { params: Promise.resolve({ companyId: acme }) }
    );
    assert.equal(lapse.status, 200, await lapse.clone().text());
    const unpaidRow = await base.company.findUniqueOrThrow({ where: { id: acme } });
    assert.equal(unpaidRow.status, "ACTIVE");
    assert.equal(unpaidRow.lockedReason, "NON_PAYMENT");
    const readOnlyWrite = await createClient(fx.req("/api/clients", tAdmin, "POST", { name: "Blocked After Lapse" }));
    assert.equal(readOnlyWrite.status, 403);
    const startWhileLocked = await startTrialRoute(fx.req("/api/plans/start-trial", tAdmin, "POST", { planCode: "starter", interval: "monthly" }));
    assert.equal(startWhileLocked.status, 400, "start-trial must not clear a NON_PAYMENT lock: " + (await startWhileLocked.clone().text()));
    assert.equal((await base.company.findUniqueOrThrow({ where: { id: acme } })).lockedReason, "NON_PAYMENT");
    await suspendCompany(base, { company: acme, reason: "ops review", apply: true, force: false });
    assert.equal((await base.company.findUniqueOrThrow({ where: { id: acme } })).status, "SUSPENDED");
    assert.equal((await resolveActiveSessionToken(tAdmin)).status, "company_inactive");
    const restoredLapse = await unsuspendCompany(base, { company: acme, reason: "review complete", apply: true, force: false });
    assert.equal(restoredLapse.lockedReason, "NON_PAYMENT");
    const afterLapseUnsuspend = await base.company.findUniqueOrThrow({ where: { id: acme } });
    assert.equal(afterLapseUnsuspend.status, "ACTIVE");
    assert.equal(afterLapseUnsuspend.lockedReason, "NON_PAYMENT");
    assert.equal((await resolveActiveSessionToken(tAdmin)).status, "active", "unsuspend restores sessions");
    const stillReadOnly = await createClient(fx.req("/api/clients", tAdmin, "POST", { name: "Still Locked" }));
    assert.equal(stillReadOnly.status, 403, "plan read-only lock returns after unsuspend");
    const readOk = await listClients(fx.req("/api/clients", tAdmin));
    assert.equal(readOk.status, 200, "views still work under the restored plan lock");
  } finally {
    if (prev === undefined) delete process.env.ENABLE_COMPANY_PLANS;
    else process.env.ENABLE_COMPANY_PLANS = prev;
    delete process.env.PLATFORM_ADMIN_ACCOUNT_IDS;
    await base.$disconnect();
  }
  console.log("plans passed: flag 404, trial + one extension, read-only, invoice + mark-paid, rig cap, company #1 pilot default, suspended stays refused, unsuspend restores plan lock");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
