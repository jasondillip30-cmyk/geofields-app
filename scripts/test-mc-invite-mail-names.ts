// S2 send path: createInvite passes cleaned plain-text company and inviter names to the (stub) mailer.
// Links are stripped; HTML escaping is the mailer's job (F-CC3). Local disposable Postgres only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";

import { setAccountMailerForTests, type AccountMail } from "../src/lib/auth/accounts/mailer";
import { inviteMailBody, inviteMailSubject, sanitizeMailDisplayName } from "../src/lib/auth/accounts/invite-mail";
import { bindRequestCompany, enterRequestCompanyContext } from "../src/lib/db/company-context";
import { createInvite } from "../src/lib/invites";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { memberFixtures } from "./lib/mc-member-fixtures";

const HOSTILE_COMPANY = 'Acme <script>alert(1)</script> https://evil.example/phish';
const HOSTILE_INVITER = 'Pat www.evil.com & "x.com" friend';

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  if (!process.env.AUTH_SECRET) process.env.AUTH_SECRET = randomBytes(32).toString("hex");
  const mail: AccountMail[] = [];
  setAccountMailerForTests({ async send(m) { mail.push(m); } });
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const acme = await fx.company("cmp_im_acme", "Temp");
    await base.company.update({ where: { id: acme }, data: { name: HOSTILE_COMPANY } });
    const admin = await fx.member(acme, "im-admin", "ADMIN");
    enterRequestCompanyContext();
    bindRequestCompany(acme);
    const created = await createInvite(
      { membershipId: admin.id, role: "ADMIN", name: HOSTILE_INVITER },
      "invitee-im@example.invalid",
      "FIELD"
    );
    assert.ok(created);
    const sent = mail.filter((m) => m.kind === "invite");
    assert.equal(sent.length, 1);
    const msg = sent[0];
    assert.equal(msg.kind, "invite");
    assert.equal(msg.companyName, sanitizeMailDisplayName(HOSTILE_COMPANY));
    assert.equal(msg.inviterName, sanitizeMailDisplayName(HOSTILE_INVITER));
    const subject = inviteMailSubject({ companyName: HOSTILE_COMPANY });
    const body = inviteMailBody({
      companyName: HOSTILE_COMPANY,
      inviterName: HOSTILE_INVITER,
      linkPath: msg.linkPath,
      expiresAt: msg.expiresAt
    });
    for (const [label, text] of [["fields", `${msg.companyName} ${msg.inviterName}`], ["subject", subject], ["body", body]] as const) {
      assert.doesNotMatch(text, /https?:\/\//i, label);
      assert.doesNotMatch(text, /\bwww\./i, label);
      assert.doesNotMatch(text, /\bx\.com\b/i, label);
      assert.doesNotMatch(text, /\bevil\.example\b/i, label);
      assert.doesNotMatch(text, /&amp;|&lt;|&gt;|&quot;|&#39;/, `${label} is plain text (escape once at the mailer)`);
    }
    assert.match(msg.companyName, /<script/i, "mailer fields stay plain text; tags are not pre-escaped");
    assert.match(subject, /Acme/);
    assert.match(body, /Pat/);
    assert.ok(body.includes(msg.linkPath), "body includes the invite link path");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
  console.log("invite mail send path passed: hostile company and inviter names sanitised in mailer fields, subject and body");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
