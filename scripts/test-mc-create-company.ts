// Self-serve "Create a company" (post-launch item 3; spec multi-company.md 3.3 item 5 and 3.6) and the setup
// wizard checklist. POST /api/companies behind ENABLE_COMPANY_SIGNUP (OFF = 404, picker hides the entry); verified
// email required; required details enforced (country, USD/TZS, time zone); one transaction makes the Company
// (status NEW_COMPANY_INITIAL_STATUS = ACTIVE, details in settingsJson) and the creator's ACTIVE ADMIN membership,
// then the normal switch issues a new session (old one revoked) and sends the new Admin to 2FA, then /setup.
// Name unique per account (case/spacing-insensitive); 3 creations per account per day (cc: key, LoginThrottle).
// The new Admin invites someone through the existing invite code; isolation both ways with GeoFields; an existing
// member of another company can also create; wizard: details cannot be skipped, skip and resume, done from real
// rows, the import step, company #1 has no checklist, non-Admins are refused. Local disposable Postgres only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import type { NextResponse } from "next/server";

import { POST as createCompany } from "../src/app/api/companies/route";
import { GET as setupGet, POST as setupPost } from "../src/app/api/company-setup/route";
import { GET as listMemberships } from "../src/app/api/account/memberships/route";
import { GET as listClients, POST as createClient } from "../src/app/api/clients/route";
import { POST as invite } from "../src/app/api/invites/route";
import { POST as acceptInvite } from "../src/app/api/invites/accept/route";
import { GET as getSession } from "../src/app/api/auth/session/route";
import { signAccountToken } from "../src/lib/auth/session";
import { companyCreateThrottleKeys, COMPANY_CREATE_THROTTLE } from "../src/lib/db/login-throttle";
import { NEW_COMPANY_INITIAL_STATUS } from "../src/lib/company-setup/profile";
import { middleware } from "../src/middleware";
import { NextRequest } from "next/server";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const DETAILS = { country: "TZ", defaultCurrency: "TZS", timezone: "Africa/Dar_es_Salaam", registrationNumber: "REG-1", tin: "" };

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  delete process.env.ENABLE_COMPANY_SIGNUP;
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    assert.equal(NEW_COMPANY_INITIAL_STATUS, "ACTIVE", "Jason Dec 5: new companies start ACTIVE (one constant)");
    const gfAdmin = await fx.member(COMPANY_A, "gf-admin", "ADMIN");
    await base.client.create({ data: { companyId: COMPANY_A, name: "GeoFields Secret Client" } });
    const founder = await fx.account("founder@example.invalid");
    const unverified = await fx.account("unverified@example.invalid", false);
    const accountToken = async (accountId: string) => (await signAccountToken({ accountId, amr: ["pwd"] })).token;
    const cookieOf = (r: Response) => (r as NextResponse).cookies?.get("gf_session")?.value ?? null;
    const post = async (token: string, body: unknown) => {
      const r = await createCompany(fx.req("/api/companies", token, "POST", body));
      return { status: r.status, body: (await r.json().catch(() => null)) as Record<string, any> | null, cookie: cookieOf(r) }; // eslint-disable-line @typescript-eslint/no-explicit-any
    };
    const companies = () => base.company.count();

    // Flag OFF (default): 404 for everyone, the picker hides the entry.
    const tFounder = await accountToken(founder.id);
    assert.equal((await post(tFounder, { name: "Acme Drilling", ...DETAILS })).status, 404, "flag OFF: 404");
    assert.equal((await fx.json(listMemberships(fx.req("/api/account/memberships", tFounder)))).body?.canCreateCompany, false, "flag OFF: no entry");
    assert.equal(await companies(), 1);

    process.env.ENABLE_COMPANY_SIGNUP = "1";
    assert.equal((await fx.json(listMemberships(fx.req("/api/account/memberships", tFounder)))).body?.canCreateCompany, true, "flag ON + verified: entry shown");
    // Middleware lets an `account` (company-less) session reach the route; the route does its own checks.
    const mw = await middleware(new NextRequest("http://localhost/api/companies", { method: "POST", headers: { cookie: "gf_session=" + tFounder, "content-type": "application/json" }, body: "{}" }));
    assert.notEqual(mw.status, 401, "middleware passes /api/companies to the route");

    // Unverified email: refused, nothing created; the picker hides the entry.
    const tUnverified = await accountToken(unverified.id);
    const unv = await post(tUnverified, { name: "Unverified Co", ...DETAILS });
    assert.equal(unv.status, 403);
    assert.equal(unv.body?.code, "EMAIL_VERIFICATION_REQUIRED");
    assert.equal((await fx.json(listMemberships(fx.req("/api/account/memberships", tUnverified)))).body?.canCreateCompany, false);
    assert.equal((await post(tFounder, null)).status, 400, "no body");
    assert.equal(await companies(), 1);

    // Required details (wizard step 1 cannot be skipped): every missing or bad field is refused.
    for (const [bad, field] of [
      [{ ...DETAILS, name: "" }, "name"], [{ name: "Acme Drilling", ...DETAILS, country: "" }, "country"],
      [{ name: "Acme Drilling", ...DETAILS, defaultCurrency: "EUR" }, "defaultCurrency"], [{ name: "Acme Drilling", ...DETAILS, timezone: "Mars/Olympus" }, "timezone"],
      [{ name: "Acme Drilling", ...DETAILS, tin: "x".repeat(65) }, "tin"]
    ] as const) {
      const r = await post(tFounder, bad);
      assert.equal(r.status, 400, `missing/bad ${field}`);
      assert.ok(r.body?.errors?.[field], `error on ${field}: ${JSON.stringify(r.body)}`);
    }
    assert.equal(await companies(), 1, "nothing created by invalid forms");
    for (const name of ["GeoFields", "  gevro ", "admin", "Support"]) {
      const r = await post(tFounder, { name, ...DETAILS });
      assert.equal(r.status, 400, `reserved name ${name}: ${JSON.stringify(r.body)}`);
      assert.ok(r.body?.errors?.name);
    }
    assert.equal(await companies(), 1, "reserved names do not create a company");


    // Create: one company, the creator its ACTIVE ADMIN, switched in with a new session, sent to 2FA then /setup.
    const oldJti = (await base.loginSession.findFirstOrThrow({ where: { accountId: founder.id, revokedAt: null }, orderBy: { createdAt: "desc" } })).id;
    const made = await post(tFounder, { name: "Acme Drilling", ...DETAILS });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.equal(made.body?.next, "/account/security?next=/setup", "new Admin sets up the authenticator first, then the wizard");
    assert.equal(made.body?.user?.role, "ADMIN");
    assert.ok(made.cookie, "new session cookie");
    const acme = await base.company.findFirstOrThrow({ where: { name: "Acme Drilling" } });
    assert.equal(acme.status, "ACTIVE");
    assert.match(acme.code, /^acme-drilling-[a-z0-9]{1,5}$/);
    assert.equal(acme.blobPrefix, `c/${acme.id}/`);
    assert.deepEqual(JSON.parse(acme.settingsJson).profile, { country: "TZ", defaultCurrency: "TZS", timezone: "Africa/Dar_es_Salaam", registrationNumber: "REG-1", tin: null });
    const acmeAdmin = await base.user.findFirstOrThrow({ where: { companyId: acme.id } });
    assert.equal(acmeAdmin.accountId, founder.id);
    assert.deepEqual([acmeAdmin.role, acmeAdmin.status, acmeAdmin.isActive], ["ADMIN", "ACTIVE", true]);
    assert.equal(await base.user.count({ where: { companyId: acme.id } }), 1, "only the creator's membership");
    assert.equal(await base.user.count({ where: { accountId: founder.id } }), 1, "membership in that company only");
    assert.ok((await base.loginSession.findUniqueOrThrow({ where: { id: oldJti } })).revokedAt, "old session revoked by the switch");
    assert.equal(await base.loginSession.count({ where: { membershipId: acmeAdmin.id, revokedAt: null } }), 1, "new session for the new membership");
    assert.equal((await base.account.findUniqueOrThrow({ where: { id: founder.id } })).lastMembershipId, acmeAdmin.id);
    assert.deepEqual((await base.auditLog.findMany({ where: { companyId: acme.id }, select: { action: true, actorId: true } })), [{ action: "company_created", actorId: acmeAdmin.id }]);
    assert.ok(await base.appSetting.findFirst({ where: { companyId: acme.id, key: "setup_wizard" } }), "wizard row");
    assert.ok(await base.accountEvent.findFirst({ where: { accountId: founder.id, type: "company_created" } }));
    // No seed data copied: no tenant rows other than membership, audit and wizard setting.
    for (const [model, n] of Object.entries({ client: await base.client.count({ where: { companyId: acme.id } }), rig: await base.rig.count({ where: { companyId: acme.id } }), project: await base.project.count({ where: { companyId: acme.id } }), costVisibilitySetting: await base.costVisibilitySetting.count({ where: { companyId: acme.id } }) })) {
      assert.equal(n, 0, `no ${model} rows copied`);
    }
    // The new cookie is enrollment-only until 2FA (every Admin): tenant routes refuse it.
    assert.equal((await listClients(fx.req("/api/clients", made.cookie!))).status, 403, "2FA enrollment required before tenant data");

    // Name unique per account (case and spacing do not matter); the 409 does not count toward the throttle.
    const dup = await post(made.cookie!, { name: "  acme   DRILLING ", ...DETAILS });
    assert.equal(dup.status, 409, JSON.stringify(dup.body));
    assert.ok(dup.body?.errors?.name);

    // The new Admin (2FA enrolled through the real routes) invites someone with the existing invite code.
    const tAcme = await fx.token(acmeAdmin.id, true);
    const sent = await fx.json(invite(fx.req("/api/invites", tAcme, "POST", { email: "crew@example.invalid", role: "FIELD" })));
    assert.equal(sent.status, 202, JSON.stringify(sent.body));
    const inviteToken = String(sent.body?.linkPath).split("#token=")[1];
    const crewAccount = await fx.account("crew@example.invalid");
    const accepted = await fx.json(acceptInvite(fx.req("/api/invites/accept", await accountToken(crewAccount.id), "POST", { token: inviteToken })));
    assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
    const crew = await base.user.findFirstOrThrow({ where: { companyId: acme.id, accountId: crewAccount.id } });
    assert.deepEqual([crew.role, crew.status], ["FIELD", "ACTIVE"]);

    // Isolation both ways (scoped client): Acme sees none of GeoFields' clients and GeoFields none of Acme's.
    assert.equal((await fx.json(createClient(fx.req("/api/clients", tAcme, "POST", { name: "Acme Only Client" })))).status, 201);
    const acmeClients = JSON.stringify((await fx.json(listClients(fx.req("/api/clients", tAcme)))).body);
    assert.ok(acmeClients.includes("Acme Only Client") && !acmeClients.includes("GeoFields Secret Client"), "Acme cannot see GeoFields data");
    const tGf = await fx.token(gfAdmin.id);
    const gfClients = JSON.stringify((await fx.json(listClients(fx.req("/api/clients", tGf)))).body);
    assert.ok(gfClients.includes("GeoFields Secret Client") && !gfClients.includes("Acme Only Client"), "GeoFields cannot see Acme data");
    assert.equal((await fx.json(listMemberships(fx.req("/api/account/memberships", tGf)))).body?.memberships.length, 1, "GeoFields admin is not in Acme");

    // Wizard / checklist: details done and cannot be skipped; skip, resume, done from real rows, import step.
    const setup = async (token: string) => fx.json(setupGet(fx.req("/api/company-setup", token)));
    const act = async (token: string, step: string, action: string) => fx.json(setupPost(fx.req("/api/company-setup", token, "POST", { step, action })));
    const stepOf = (body: Record<string, any> | null, key: string) => body?.data.steps.find((s: { key: string }) => s.key === key); // eslint-disable-line @typescript-eslint/no-explicit-any
    let s = await setup(tAcme);
    assert.equal(s.status, 200);
    assert.equal(s.body?.data.applicable, true);
    assert.deepEqual(stepOf(s.body, "details"), { ...stepOf(s.body, "details"), done: true, optional: false });
    assert.equal(stepOf(s.body, "client").done, true, "client done from the real row");
    assert.equal(stepOf(s.body, "staff").done, true, "staff done: an invite exists and a second member joined");
    assert.equal(stepOf(s.body, "rigs").done, false);
    assert.equal((await act(tAcme, "details", "skip")).status, 400, "details cannot be skipped");
    assert.equal((await act(tAcme, "rigs", "explode")).status, 400);
    assert.equal((await act(tAcme, "rigs", "import_requested")).status, 400);
    s = await act(tAcme, "rigs", "skip");
    assert.equal(s.status, 200);
    assert.equal(stepOf(s.body, "rigs").skipped, true);
    assert.ok(!s.body?.data.left.includes("rigs"), "skipped is not left");
    // Skipping never blocks the app: a rig can still be added, and the checklist is resumable.
    s = await act(tAcme, "rigs", "resume");
    assert.equal(stepOf(s.body, "rigs").skipped, false);
    assert.ok(s.body?.data.left.includes("rigs"), "resumed step is left again");
    s = await act(tAcme, "import", "import_requested");
    assert.equal(stepOf(s.body, "import").done, true);
    for (const step of ["rigs", "project_rates", "roles_reviewers", "cost_toggle"]) s = await act(tAcme, step, "skip");
    assert.equal(s.body?.data.complete, true, "every step done or skipped");
    assert.equal((await setup(tAcme)).body?.data.complete, true, "state stored");
    assert.deepEqual((await setup(tGf)).body?.data, { applicable: false }, "company #1 has no checklist");
    assert.equal((await setup(await fx.token(crew.id))).status, 403, "Field member cannot see the wizard");
    assert.equal((await act(tGf, "rigs", "skip")).status, 404, "company #1 cannot write a wizard row");
    assert.equal(await base.appSetting.count({ where: { companyId: COMPANY_A, key: "setup_wizard" } }), 0);

    // An existing member of another company (GeoFields Admin) also creates, from a GeoFields session.
    const second = await post(tGf, { name: "Second Co", ...DETAILS, defaultCurrency: "USD" });
    assert.equal(second.status, 201, JSON.stringify(second.body));
    const secondCo = await base.company.findFirstOrThrow({ where: { name: "Second Co" } });
    assert.equal(await base.user.count({ where: { accountId: gfAdmin.accountId!, status: "ACTIVE" } }), 2, "GeoFields membership kept, new Admin membership added");
    assert.equal((await base.user.findUniqueOrThrow({ where: { id: gfAdmin.id } })).role, "ADMIN");
    assert.equal(await base.user.count({ where: { companyId: secondCo.id } }), 1);
    assert.equal((await getSession(fx.req("/api/auth/session", tGf))).status, 401, "the GeoFields session was switched out");
    // Same name in another account is fine (unique per account, not global).
    const otherFounder = await fx.account("other@example.invalid");
    assert.equal((await post(await accountToken(otherFounder.id), { name: "Acme Drilling", ...DETAILS })).status, 201, "another account may use the same name");

    // Throttle: 3 creations per account per day (founder has 1; two more pass, the fourth is refused; no row made).
    assert.equal(COMPANY_CREATE_THROTTLE.maxPerAccount, 3);
    assert.equal((await post(await accountToken(founder.id), { name: "Acme Two", ...DETAILS })).status, 201);
    assert.equal((await post(await accountToken(founder.id), { name: "Acme Three", ...DETAILS })).status, 201);
    const before = await companies();
    const throttled = await post(await accountToken(founder.id), { name: "Acme Four", ...DETAILS });
    assert.equal(throttled.status, 429, JSON.stringify(throttled.body));
    assert.equal(await companies(), before, "throttled: nothing created");
    assert.equal(await base.user.count({ where: { accountId: founder.id } }), 3);
    assert.equal(companyCreateThrottleKeys({ accountId: "a", ip: "unknown" }).ip, null, "unknown IP has no IP key");
    assert.ok(await base.loginThrottle.findUnique({ where: { keyHash: companyCreateThrottleKeys({ accountId: founder.id, ip: null }).account } }), "cc: key stored as a hash");

    // Flag OFF again: 404 even for a verified, signed-in account.
    delete process.env.ENABLE_COMPANY_SIGNUP;
    assert.equal((await post(await accountToken(otherFounder.id), { name: "Later Co", ...DETAILS })).status, 404);
    console.log("create-company passed: flag OFF 404 + hidden, verified only, required details, one-transaction company + ADMIN membership, switch (old session revoked, 2FA then /setup), per-account name, throttle, invite works, isolation both ways, existing member creates, wizard skip/resume/done-from-rows, details unskippable");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
