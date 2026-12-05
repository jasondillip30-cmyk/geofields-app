// S2 (Sentinel create-company review): invite mail company and inviter names are HTML-escaped, length-capped,
// and have http(s)://, www., and bare domains (e.g. x.com) stripped, in both subject and body. No database.
import assert from "node:assert/strict";

import {
  MAIL_DISPLAY_NAME_MAX,
  inviteMailBody,
  inviteMailSubject,
  sanitizeMailDisplayName
} from "../src/lib/auth/accounts/invite-mail";

const expiresAt = new Date("2026-12-12T12:00:00.000Z");

const hostileCompany = 'Acme <script>alert(1)</script> https://evil.example/phish';
const hostileInviter = 'Pat www.evil.com & "x.com" friend';

const company = sanitizeMailDisplayName(hostileCompany);
const inviter = sanitizeMailDisplayName(hostileInviter);
const subject = inviteMailSubject({ companyName: hostileCompany });
const body = inviteMailBody({
  companyName: hostileCompany,
  inviterName: hostileInviter,
  linkPath: "/invite/tok",
  expiresAt
});

for (const [label, text] of [["sanitized company", company], ["sanitized inviter", inviter], ["subject", subject], ["body", body]] as const) {
  assert.doesNotMatch(text, /<script/i, `${label} must escape HTML tags`);
  assert.doesNotMatch(text, /https?:\/\//i, `${label} must strip http(s) URLs`);
  assert.doesNotMatch(text, /\bwww\./i, `${label} must strip www. links`);
  assert.doesNotMatch(text, /\bevil\.example\b/i, `${label} must strip the URL host`);
  assert.doesNotMatch(text, /\bx\.com\b/i, `${label} must strip bare domains such as x.com`);
}

assert.match(company, /Acme/);
assert.match(company, /&lt;script&gt;/);
assert.match(inviter, /Pat/);
assert.match(inviter, /&amp;/);
assert.match(inviter, /&quot;/);
assert.match(inviter, /friend/);
assert.match(subject, /Acme/);
assert.match(body, /Pat/);
assert.match(body, /Acme/);
assert.match(body, /\/invite\/tok/);

assert.equal(sanitizeMailDisplayName("Acme Inc."), "Acme Inc.", "a plain company name with Inc. is unchanged");
assert.equal(sanitizeMailDisplayName("  Acme   Drilling  "), "Acme Drilling");

const long = "N".repeat(MAIL_DISPLAY_NAME_MAX + 40);
const capped = sanitizeMailDisplayName(long);
assert.equal(capped.length, MAIL_DISPLAY_NAME_MAX);
assert.equal(capped, "N".repeat(MAIL_DISPLAY_NAME_MAX));

console.log("invite mail name sanitise passed: HTML escaped, length capped, URLs and bare domains stripped in subject and body");
