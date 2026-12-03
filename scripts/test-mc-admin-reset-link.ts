// Wave 1 (staff-batch-plan section 9, Resend deferred): an Admin makes a password reset link from the Employees page and copies it to the person:
// Admin only, ACTIVE members of the Admin's own company only (another company's member is 404), 24 hours, single use, revokes the
// account's other live reset links, never mailed, never in logs or the audit log, refused for an account that also belongs to
// another company. The link works with the existing /api/auth/password-reset/confirm. Local disposable Postgres only.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";

import { POST as confirm } from "../src/app/api/auth/password-reset/confirm/route";
import { POST as resetLink } from "../src/app/api/members/[membershipId]/reset-link/route";
import { ADMIN_RESET_TTL_MS } from "../src/lib/auth/accounts/admin-reset";
import { setAccountMailerForTests, type AccountMail } from "../src/lib/auth/accounts/mailer";
import { verifyAccountPassword } from "../src/lib/auth/accounts/passwords";
import { requestPasswordReset } from "../src/lib/auth/accounts/password-reset";
import { tokenFromLinkPath } from "../src/lib/auth/token-links";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const B = "cmp_mc_adminreset_b";
const sha = (v: string) => createHash("sha256").update(v).digest("hex");

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  const mail: AccountMail[] = [];
  setAccountMailerForTests({ async send(m) { mail.push(m); } });
  const logs: string[] = [];
  const real = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  const restore = () => Object.assign(console, real);
  console.error = console.warn = console.log = console.info = (...args: unknown[]) => { logs.push(args.map(String).join(" ")); };
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    await fx.company(B, "MC AdminReset B");
    const adminA = await fx.member(COMPANY_A, "rl-admin-a", "ADMIN");
    const managerA = await fx.member(COMPANY_A, "rl-manager-a", "MANAGER");
    const staffA = await fx.member(COMPANY_A, "rl-staff-a", "FIELD");
    const pendingA = await fx.member(COMPANY_A, "rl-pending-a", "FIELD", { status: "PENDING", isActive: false });
    const adminB = await fx.member(B, "rl-admin-b", "ADMIN");
    const staffB = await fx.member(B, "rl-staff-b", "FIELD");
    const sharedAccount = await base.account.findUniqueOrThrow({ where: { email: "rl-staff-a@example.invalid" } });
    const sharedB = await base.user.create({ data: { companyId: B, email: sharedAccount.email, fullName: "Shared in B", passwordHash: "account-login-only", role: "FIELD", accountId: sharedAccount.id } });
    const [tAdminA, tManagerA, tStaffA, tAdminB] = await Promise.all([fx.token(adminA.id), fx.token(managerA.id), fx.token(staffA.id), fx.token(adminB.id)]);
    mail.length = 0; // 2FA enrolment notices of the test Admins / Managers
    const make = async (token: string, membershipId: string) => {
      const res = await resetLink(fx.req(`/api/members/${membershipId}/reset-link`, token, "POST", {}), fx.params({ membershipId }));
      return { status: res.status, cache: res.headers.get("cache-control"), body: (await res.json()) as Record<string, any> }; // eslint-disable-line @typescript-eslint/no-explicit-any
    };

    // 1. Who may: only an Admin; only an ACTIVE member of their own company; an account that also belongs to another company is refused.
    assert.equal((await make(tManagerA, staffA.id)).status, 403, "a Manager cannot");
    assert.equal((await make(tStaffA, staffA.id)).status, 403, "staff cannot");
    assert.equal((await make(tAdminB, adminA.id)).status, 404, "an Admin of B cannot reach A's member");
    assert.equal((await make(tAdminA, staffB.id)).status, 404, "an Admin of A cannot reach B's member");
    assert.equal((await make(tAdminA, pendingA.id)).status, 409, "a PENDING member needs approval first");
    const shared = await make(tAdminA, staffA.id);
    assert.equal(shared.status, 409, "also a member of company B: refused");
    assert.match(String(shared.body.message), /another company/);
    // Sentinel S3: an Admin cannot make a link for ANOTHER Admin (403, nothing made); a second Admin in the same company is the case.
    const adminA2 = await fx.member(COMPANY_A, "rl-admin-a2", "ADMIN");
    const peer = await make(tAdminA, adminA2.id);
    assert.equal(peer.status, 403, "an Admin cannot reset a peer Admin");
    assert.match(String(peer.body.message), /another Admin/);
    assert.equal(await base.accountToken.count({ where: { account: { email: adminA2.email } } }), 0, "no token for the peer");
    assert.equal(await base.auditLog.count({ where: { action: "password_reset_link_issued", entityId: adminA2.id } }), 0);
    assert.equal(mail.filter((m) => m.kind === "password_reset").length, 0);
    assert.equal(await base.accountToken.count({ where: { kind: "PASSWORD_RESET" } }), 0, "nothing was made by any refusal");
    await base.user.update({ where: { id: sharedB.id }, data: { status: "REMOVED", isActive: false, removedAt: new Date() } }); // only a REMOVED membership elsewhere: fine

    // 2. The Admin of the same company: a link, 24 hours, not cached, nothing mailed, audited without the link.
    const before = Date.now();
    const first = await make(tAdminA, staffA.id);
    assert.equal(first.status, 200);
    assert.equal(first.cache, "no-store");
    assert.match(String(first.body.data.path), /^\/reset-password#token=[A-Za-z0-9_-]{43}$/);
    const token1 = tokenFromLinkPath(String(first.body.data.path));
    const row1 = await base.accountToken.findUniqueOrThrow({ where: { linkTokenHash: sha(token1) } });
    assert.deepEqual([row1.kind, row1.accountId, row1.usedAt, row1.revokedAt], ["PASSWORD_RESET", sharedAccount.id, null, null]);
    const ttl = row1.expiresAt.getTime() - row1.sentAt.getTime();
    assert.equal(ttl, ADMIN_RESET_TTL_MS);
    assert.equal(ttl, 24 * 60 * 60 * 1000, "24 hours");
    assert.ok(row1.expiresAt.getTime() > before + 23 * 3600_000);
    assert.equal(new Date(first.body.data.expiresAt).getTime(), row1.expiresAt.getTime());
    assert.equal(mail.length, 0, "nothing is mailed");
    const audit = await base.auditLog.findFirstOrThrow({ where: { companyId: COMPANY_A, action: "password_reset_link_issued" } });
    assert.deepEqual([audit.actorId, audit.actorRole, audit.entityId], [adminA.id, "ADMIN", staffA.id]);
    const after1 = JSON.parse(audit.afterValueJson ?? "{}");
    assert.deepEqual([after1.accountId, after1.companyId, after1.membershipId], [sharedAccount.id, COMPANY_A, staffA.id]);
    assert.ok(!JSON.stringify(await base.auditLog.findMany()).includes(token1), "the link is not in the audit log");

    // 3. Making another link revokes the first (and any mailed self-service link); only the newest works.
    await requestPasswordReset("rl-staff-a@example.invalid", { now: new Date(Date.now() + 2 * 60_000) }); // a self-service request (mail goes to the stub capture)
    const selfMail = mail.find((m) => m.kind === "password_reset");
    assert.ok(selfMail, "the self-service path still exists (stub)");
    const selfToken = tokenFromLinkPath(selfMail && selfMail.kind === "password_reset" ? selfMail.linkPath : "");
    const second = await make(tAdminA, staffA.id);
    assert.equal(second.status, 200);
    const token2 = tokenFromLinkPath(String(second.body.data.path));
    assert.notEqual(token2, token1);
    assert.equal(await base.accountToken.count({ where: { accountId: sharedAccount.id, kind: "PASSWORD_RESET", usedAt: null, revokedAt: null } }), 1, "one live reset link");
    const confirmCall = async (token: string, password: string) => {
      const res = await confirm(new Request("http://localhost/api/auth/password-reset/confirm", { method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9" }, body: JSON.stringify({ token, password }) }));
      return { status: res.status, body: (await res.json().catch(() => null)) as Record<string, unknown> | null };
    };
    assert.equal((await confirmCall(token1, "first links new password")).status, 400, "the first admin link is revoked");
    assert.equal((await confirmCall(selfToken, "mailed links new password")).status, 400, "so is the mailed one");

    // 4. The newest link sets the password through the existing confirm route; it is single use; sessions end.
    const session = await base.loginSession.create({ data: { accountId: sharedAccount.id, amr: ["pwd"], expiresAt: new Date(Date.now() + 3600_000) } });
    const used = await confirmCall(token2, "the new chosen password");
    assert.equal(used.status, 200, JSON.stringify(used.body));
    const acct = await base.account.findUniqueOrThrow({ where: { id: sharedAccount.id } });
    assert.equal(await verifyAccountPassword("the new chosen password", acct.passwordHash), true);
    assert.ok(acct.emailVerifiedAt);
    assert.ok((await base.loginSession.findUniqueOrThrow({ where: { id: session.id } })).revokedAt, "sessions ended");
    assert.equal((await confirmCall(token2, "another password again")).status, 400, "single use");

    // 5. Expiry: a link past 24 hours does not work.
    const third = await make(tAdminA, staffA.id);
    const token3 = tokenFromLinkPath(String(third.body.data.path));
    await base.accountToken.update({ where: { linkTokenHash: sha(token3) }, data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.equal((await confirmCall(token3, "too late for this one")).status, 400, "expired");

    // 5b. Sentinel S3: an Admin may make a link for themselves; the token and its audit row are ONE transaction: when the audit insert
    //     fails (forced here with a trigger on AuditLog), no token is left behind and the call fails.
    const selfLink = await make(tAdminA, adminA.id);
    assert.equal(selfLink.status, 200, "an Admin can make a link for their own membership");
    const tokensBefore = await base.accountToken.count();
    const liveBefore = await base.accountToken.count({ where: { accountId: sharedAccount.id, kind: "PASSWORD_RESET", revokedAt: null } });
    const auditBefore = await base.auditLog.count({ where: { action: "password_reset_link_issued" } });
    await base.$executeRawUnsafe(`CREATE OR REPLACE FUNCTION mc_fail_reset_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW."action" = 'password_reset_link_issued' THEN RAISE EXCEPTION 'forced audit failure'; END IF; RETURN NEW; END $$`);
    await base.$executeRawUnsafe(`CREATE TRIGGER mc_fail_reset_audit_trg BEFORE INSERT ON "AuditLog" FOR EACH ROW EXECUTE FUNCTION mc_fail_reset_audit()`);
    try {
      const failed = await make(tAdminA, staffA.id).catch((e) => ({ status: 500, error: String(e) }));
      assert.notEqual(failed.status, 200, "the call fails when the audit row cannot be written");
    } finally {
      await base.$executeRawUnsafe(`DROP TRIGGER mc_fail_reset_audit_trg ON "AuditLog"`);
      await base.$executeRawUnsafe(`DROP FUNCTION mc_fail_reset_audit()`);
    }
    assert.equal(await base.accountToken.count(), tokensBefore, "no token was left behind by the failed audit");
    assert.equal(await base.accountToken.count({ where: { accountId: sharedAccount.id, kind: "PASSWORD_RESET", revokedAt: null } }), liveBefore, "and the account's other links were not revoked either (one transaction)");
    assert.equal(await base.auditLog.count({ where: { action: "password_reset_link_issued" } }), auditBefore);

    // 5c. Scout F1: a DEACTIVATED member (isActive false, status still ACTIVE) gets no link (409, nothing made, nothing audited), and a
    //     link that already exists stops working when the person is deactivated afterwards: nothing changes, the link is not used up.
    const off = await fx.member(COMPANY_A, "rl-deactivated", "FIELD", { isActive: false });
    const offBefore = await base.auditLog.count({ where: { action: "password_reset_link_issued" } });
    const refusedOff = await make(tAdminA, off.id);
    assert.equal(refusedOff.status, 409, "a deactivated member is refused");
    assert.equal(await base.accountToken.count({ where: { account: { email: off.email } } }), 0, "no token for them");
    assert.equal(await base.auditLog.count({ where: { action: "password_reset_link_issued" } }), offBefore);
    const later = await fx.member(COMPANY_A, "rl-later-off", "FIELD");
    const laterLink = await make(tAdminA, later.id);
    assert.equal(laterLink.status, 200);
    const laterToken = tokenFromLinkPath(String(laterLink.body.data.path));
    await base.user.update({ where: { id: later.id }, data: { isActive: false } });
    const laterAccount = await base.account.findUniqueOrThrow({ where: { email: later.email } });
    const used2 = await confirmCall(laterToken, "password chosen after deactivation");
    assert.equal(used2.status, 400, "the existing link no longer works for a deactivated member");
    const after2 = await base.account.findUniqueOrThrow({ where: { id: laterAccount.id } });
    assert.equal(after2.passwordHash, laterAccount.passwordHash, "the password was not changed");
    assert.equal((await base.accountToken.findUniqueOrThrow({ where: { linkTokenHash: sha(laterToken) } })).usedAt, null, "and the link was not used up");
    await base.user.update({ where: { id: later.id }, data: { isActive: true } });
    assert.equal((await confirmCall(laterToken, "password chosen after reactivation")).status, 200, "active again: the same link works");

    // 6. The link is never logged; the Employees page has the Admin-only action; the forgot-password page points to the Admin.
    assert.ok(!logs.join("\n").includes(token1) && !logs.join("\n").includes(token2) && !logs.join("\n").includes(token3), "no link in any log line");
    const page = readFileSync("src/app/employees/page.tsx", "utf8");
    assert.match(page, /\/reset-link/);
    assert.match(page, /viewerRole === "ADMIN" && employee\.status === "ACTIVE"/);
    assert.match(page, /ShownOnceLink/);
    assert.match(readFileSync("src/app/forgot-password/page.tsx", "utf8"), /ask your company Admin/);
    const routeSrc = readFileSync("src/app/api/members/[membershipId]/reset-link/route.ts", "utf8");
    assert.ok(!/getAccountMailer|from "[^"]*mailer"|from "resend"/i.test(routeSrc + readFileSync("src/lib/auth/accounts/admin-reset.ts", "utf8")), "nothing mails");
    restore();
    console.log("admin reset link passed: Admin only, own-company ACTIVE members only (404 across companies, 409 for a shared account), 24 h single use, revokes other live links, audited without the link, never mailed or logged");
  } finally {
    restore();
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
