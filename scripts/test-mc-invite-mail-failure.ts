// Sentinel S-a (launch-integrated): the invite is saved before the email is sent, so a mail failure (provider down, or production mail not
// configured) must not turn into a 500 with no link (that broke the copy-link flow). The Admin gets the normal 202 with the copy link and a
// non-revealing `emailSent: false`; a successful send adds no new key. Both invite entry points (/api/invites, /api/employees) and the UI
// notice are covered. Local disposable Postgres only (test-mc-*); nothing is sent.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { NextRequest } from "next/server";

import { POST as inviteRoute } from "../src/app/api/invites/route";
import { POST as employeesRoute } from "../src/app/api/employees/route";
import { setAccountMailerForTests, unconfiguredResendMailer, type AccountMail, type AccountMailer } from "../src/lib/auth/accounts/mailer";
import { INVITE_SENT_MESSAGE } from "../src/lib/invites";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { testSessionToken } from "./lib/mc-session";

const SECRET = "PROVIDER_SECRET_detail_77b1";
const logs: string[] = [];
for (const level of ["log", "info", "warn", "error", "debug"] as const) {
  console[level] = (...args: unknown[]) => { logs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")); };
}

async function main() {
  process.exitCode = 1; // cleared only by the last line
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    const account = await base.account.create({ data: { email: "admin.s-a@example.invalid", firstName: "Ad", surname: "Min", passwordHash: await hash("pw-invite-mail-failure-1", 4), emailVerifiedAt: new Date() } });
    const admin = await base.user.create({ data: { companyId: "cmp_geofields", email: account.email, fullName: "Admin S-a", passwordHash: "legacy-not-a-login", role: "ADMIN", accountId: account.id } });
    const token = await testSessionToken(admin.id);
    let ip = 0;
    const call = async (handler: (r: NextRequest) => Promise<Response>, path: string, body: unknown) => {
      const res = await handler(new NextRequest("http://localhost" + path, {
        method: "POST", headers: { cookie: "gf_session=" + token, "content-type": "application/json", "x-forwarded-for": `192.0.2.${++ip % 250}` }, body: JSON.stringify(body)
      }));
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };

    const throwing: AccountMailer = { async send(m: AccountMail) { throw new Error(`${SECRET} for ${m.to}`); } };
    const sentMail: AccountMail[] = [];
    let n = 0;
    for (const [label, mailer] of [["provider throws", throwing], ["production mail unconfigured", unconfiguredResendMailer]] as const) {
      setAccountMailerForTests(mailer);
      for (const [route, path] of [[inviteRoute, "/api/invites"], [employeesRoute, "/api/employees"]] as const) {
        const email = `invitee${++n}@example.invalid`;
        logs.length = 0;
        const r = await call(route, path, { email, role: "FIELD" });
        assert.equal(r.status, 202, `${label} ${path}: success, not 500`);
        assert.equal(r.body.message, INVITE_SENT_MESSAGE);
        assert.match(String(r.body.linkPath), /^\/invite#token=[A-Za-z0-9_-]{43}$/, `${label} ${path}: the copy link is present`);
        assert.ok(r.body.expiresAt, "expiry present");
        assert.strictEqual(r.body.emailSent, false, `${label} ${path}: emailSent is false`);
        assert.deepEqual(Object.keys(r.body).sort(), ["emailSent", "expiresAt", "linkPath", "message"], `${label} ${path}: only the one new, non-revealing key`);
        const saved = await base.userInvite.findFirst({ where: { email, acceptedAt: null, revokedAt: null } });
        assert.ok(saved, `${label} ${path}: the invite was saved`);
        assert.ok(await base.auditLog.findFirst({ where: { entityType: "invite", entityId: saved.id } }), "audit row kept");
        const joined = logs.join("\n");
        assert.ok(!joined.includes(SECRET) && !joined.includes(email) && !joined.includes("token="), `${label} ${path}: logs carry no provider detail, address or link`);
      }
    }

    // A working mailer: the same response as before this change (no emailSent key), and the mail is sent once.
    setAccountMailerForTests({ async send(m) { sentMail.push(m); } });
    const ok = await call(inviteRoute, "/api/invites", { email: "invitee-ok@example.invalid", role: "FIELD" });
    assert.equal(ok.status, 202);
    assert.deepEqual(Object.keys(ok.body).sort(), ["expiresAt", "linkPath", "message"]);
    assert.equal(sentMail.filter((m) => m.kind === "invite").length, 1);

    // UI: both invite screens tell the Admin to copy the link when the email was not sent.
    for (const file of ["src/app/employees/setup/page.tsx", "src/components/employees/member-access-panels.tsx"]) {
      const source = readFileSync(file, "utf8");
      assert.match(source, /emailSent === false/, `${file}: reads emailSent`);
      assert.ok(source.includes("Email not sent. Copy the link instead."), `${file}: shows the copy-link notice`);
    }
    setAccountMailerForTests(null);
    process.exitCode = 0;
    process.stdout.write("invite mail failure: invite saved, 202 with copy link and emailSent:false on both entry points; success response unchanged; UI shows the notice; logs clean.\n");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => { process.stderr.write(String((error as Error)?.stack || error) + "\n"); process.exitCode = 1; });
