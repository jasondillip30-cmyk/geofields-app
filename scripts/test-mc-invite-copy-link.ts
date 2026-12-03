// Wave 1 (staff-batch-plan section 9, Resend deferred): an invite comes back with its own link, once, for the Admin / Manager to copy to the
// person (only the hash is stored); a new link for the same address replaces the old one; the link is not cached, not in the open-invites list,
// not in the audit log; the Employees page has the copy action. Local disposable Postgres only.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";

import { GET as listInvites, POST as inviteRoute, DELETE as revokeRoute } from "../src/app/api/invites/route";
import { POST as employeesPost } from "../src/app/api/employees/route";
import { checkSignupToken } from "../src/lib/auth/accounts/joining";
import { setAccountMailerForTests, type AccountMail } from "../src/lib/auth/accounts/mailer";
import { tokenFromLinkPath } from "../src/lib/auth/token-links";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const sha = (v: string) => createHash("sha256").update(v).digest("hex");

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  const mail: AccountMail[] = [];
  setAccountMailerForTests({ async send(m) { mail.push(m); } });
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const admin = await fx.member(COMPANY_A, "copy-admin", "ADMIN");
    const manager = await fx.member(COMPANY_A, "copy-manager", "MANAGER");
    const office = await fx.member(COMPANY_A, "copy-office", "OFFICE");
    const [tAdmin, tManager, tOffice] = await Promise.all([fx.token(admin.id), fx.token(manager.id), fx.token(office.id)]);
    const post = async (token: string, body: unknown) => {
      const res = await inviteRoute(fx.req("/api/invites", token, "POST", body));
      return { status: res.status, cache: res.headers.get("cache-control"), body: (await res.json()) as Record<string, unknown> };
    };

    // 1. The Admin gets the link with the 202; it is the invite's real token, usable for signup and accept, not cached.
    const first = await post(tAdmin, { email: "Copy.Me@example.invalid", role: "FIELD" });
    assert.equal(first.status, 202);
    assert.equal(first.cache, "no-store");
    const path1 = String(first.body.linkPath);
    assert.match(path1, /^\/invite#token=[A-Za-z0-9_-]{43}$/);
    const token1 = tokenFromLinkPath(path1);
    const row1 = await base.userInvite.findUniqueOrThrow({ where: { tokenHash: sha(token1) } });
    assert.deepEqual([row1.email, row1.role, row1.companyId, row1.createdById], ["copy.me@example.invalid", "FIELD", COMPANY_A, admin.id]);
    assert.equal(new Date(String(first.body.expiresAt)).getTime(), row1.expiresAt.getTime());
    assert.deepEqual(await checkSignupToken({ kind: "invite", token: token1 }, "copy.me@example.invalid"), { ok: true }, "the copied link is live");
    const mailed = mail.find((m) => m.kind === "invite");
    assert.equal(mailed?.kind === "invite" && mailed.linkPath, path1, "the (stub) mail interface still gets the same link");

    // 2. Never again: not in the open-invites list, not in the audit log, not stored in clear.
    const list = JSON.stringify(await (await listInvites(fx.req("/api/invites", tAdmin))).json());
    assert.ok(!list.includes(token1) && !list.includes("#token="), "the list carries no link");
    const audits = JSON.stringify(await base.auditLog.findMany({ where: { companyId: COMPANY_A } }));
    assert.ok(!audits.includes(token1), "the audit log carries no link");
    assert.equal(row1.tokenHash.includes(token1), false);

    // 3. "New link" for the same address (a Manager may, rule 2): a fresh link, the old one is revoked and dead.
    const second = await post(tManager, { email: "copy.me@example.invalid", role: "FIELD" });
    assert.equal(second.status, 202);
    const token2 = tokenFromLinkPath(String(second.body.linkPath));
    assert.notEqual(token2, token1);
    assert.deepEqual(await checkSignupToken({ kind: "invite", token: token1 }, "copy.me@example.invalid"), { ok: false, reason: "invalid" }, "the old link no longer works");
    assert.deepEqual(await checkSignupToken({ kind: "invite", token: token2 }, "copy.me@example.invalid"), { ok: true });
    assert.equal(await base.userInvite.count({ where: { email: "copy.me@example.invalid", acceptedAt: null, revokedAt: null } }), 1, "one open invite");

    // 4. A Manager re-inviting someone an Admin invited as MANAGER: nothing is replaced, no link comes back (same 202, same message).
    const high = await post(tAdmin, { email: "high@example.invalid", role: "MANAGER" });
    assert.ok(high.body.linkPath);
    const blocked = await post(tManager, { email: "high@example.invalid", role: "FIELD" });
    assert.equal(blocked.status, 202);
    assert.equal(blocked.body.message, high.body.message);
    assert.equal(blocked.body.linkPath, undefined, "no link for an invite the actor may not replace");
    assert.deepEqual(await checkSignupToken({ kind: "invite", token: tokenFromLinkPath(String(high.body.linkPath)) }, "high@example.invalid"), { ok: true }, "the Admin's link is untouched");

    // 5. Other roles and the Employees page POST: OFFICE cannot invite; the setup page's POST (/api/employees) returns the link too.
    assert.equal((await post(tOffice, { email: "nope@example.invalid", role: "FIELD" })).status, 403);
    assert.equal(await base.userInvite.count({ where: { email: "nope@example.invalid" } }), 0);
    const viaEmployees = await employeesPost(fx.req("/api/employees", tAdmin, "POST", { email: "setup@example.invalid", role: "OFFICE" }));
    const viaBody = (await viaEmployees.json()) as Record<string, unknown>;
    assert.equal(viaEmployees.status, 202);
    assert.equal(viaEmployees.headers.get("cache-control"), "no-store");
    assert.match(String(viaBody.linkPath), /^\/invite#token=[A-Za-z0-9_-]{43}$/);

    // 6. Revoke from the panel's list kills the link.
    const open = await base.userInvite.findFirstOrThrow({ where: { email: "setup@example.invalid", revokedAt: null } });
    assert.equal((await revokeRoute(fx.req("/api/invites", tAdmin, "DELETE", { inviteId: open.id }))).status, 200);
    assert.deepEqual(await checkSignupToken({ kind: "invite", token: tokenFromLinkPath(String(viaBody.linkPath)) }, "setup@example.invalid"), { ok: false, reason: "invalid" });

    // 7. The Employees page has the copy action: an Open invites panel with New link / Copy / Revoke, and the setup page shows the link once.
    const panels = readFileSync("src/components/employees/member-access-panels.tsx", "utf8");
    const page = readFileSync("src/app/employees/page.tsx", "utf8");
    const setup = readFileSync("src/app/employees/setup/page.tsx", "utf8");
    assert.match(panels, /export function OpenInvitesPanel/);
    assert.match(panels, /fetch\(url|call\("\/api\/invites"/);
    assert.match(panels, /New link/);
    assert.match(panels, /navigator\.clipboard\?\.writeText\(url\)/);
    assert.match(page, /<OpenInvitesPanel \/>/);
    assert.match(setup, /ShownOnceLink/);
    assert.ok(!/link in the email/i.test(setup), "the page no longer says the link was emailed");
    assert.ok(!/localStorage/.test(panels + setup), "the link is held in memory only");
    // Scout F3: the invite flow talks about a link to copy and send, never about an email being sent.
    assert.match(setup, /Create invite link/);
    assert.match(setup, /Copy this link and send it to them/);
    assert.match(page, /Create invite link/);
    assert.match(panels, /Use Create invite link to make one/);
    const inviteTexts = [setup, panels, page].join("\n");
    for (const old of [/Send invite/i, /We email them/i, /email(ed)? (them|a link|the link)/i, /Invite sent/i, /invitation email/i, /check your email/i]) assert.ok(!old.test(inviteTexts), `old email wording is gone: ${old}`);
    assert.ok(!/Open email invites|Invite employee\b/.test(inviteTexts), "no 'email invites' / old button name");
    const { INVITE_SENT_MESSAGE } = await import("../src/lib/invites");
    assert.ok(!/email|mail/i.test(INVITE_SENT_MESSAGE), "the API answer has no mail wording: " + INVITE_SENT_MESSAGE);

    console.log("invite copy link passed: the invite answer carries its own link once (not cached, not listed, not audited); a new link replaces the old; reach rule keeps higher invites; the Employees page has Open invites with New link / Copy / Revoke");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
