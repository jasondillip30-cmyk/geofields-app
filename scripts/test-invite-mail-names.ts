// Invite mail names: links stripped, length-capped after cleanup, subject and mailer fields are plain text.
// HTML escaping happens once, at the mailer (escapeMailHtml), never in sanitizeMailDisplayName. No database.
import assert from "node:assert/strict";

import {
  MAIL_DISPLAY_NAME_MAX,
  escapeMailHtml,
  inviteMailBody,
  inviteMailSubject,
  sanitizeMailDisplayName
} from "../src/lib/auth/accounts/invite-mail";

const expiresAt = new Date("2026-12-12T12:00:00.000Z");

const hostileCompany = 'Acme <script>alert(1)</script> https://evil.example/phish';
const hostileInviter = 'Pat www.evil.com & "x.com" friend';
const plainAmpersand = 'O\'Brien "Drilling" & Co';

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
  assert.doesNotMatch(text, /https?:\/\//i, `${label} must strip http(s) URLs`);
  assert.doesNotMatch(text, /\bwww\./i, `${label} must strip www. links`);
  assert.doesNotMatch(text, /\bevil\.example\b/i, `${label} must strip the URL host`);
  assert.doesNotMatch(text, /\bx\.com\b/i, `${label} must strip bare domains such as x.com`);
}

assert.equal(company, "Acme <script>alert(1)</script>", "sanitize must not HTML-escape; the mailer does that once");
assert.match(inviter, /Pat/);
assert.match(inviter, /&/);
assert.match(inviter, /friend/);
assert.doesNotMatch(inviter, /&amp;|&quot;/, "inviter field is plain text");

assert.match(company, /Acme/);
assert.match(inviter, /Pat/);
assert.match(inviter, /friend/);
assert.match(subject, /Acme/);
assert.match(body, /Pat/);
assert.match(body, /Acme/);
assert.match(body, /\/invite\/tok/);

assert.equal(sanitizeMailDisplayName(plainAmpersand), plainAmpersand);
const plainSubject = inviteMailSubject({ companyName: plainAmpersand });
assert.equal(plainSubject, `You're invited to join ${plainAmpersand}`);
assert.doesNotMatch(plainSubject, /&amp;|&lt;|&gt;|&quot;|&#39;/, "the subject is plain text with no HTML entities");
assert.doesNotMatch(sanitizeMailDisplayName(plainAmpersand), /&amp;|&quot;|&#39;/, "sanitize does not escape");

assert.equal(escapeMailHtml(plainAmpersand), "O&#39;Brien &quot;Drilling&quot; &amp; Co");
assert.equal(escapeMailHtml(company), "Acme &lt;script&gt;alert(1)&lt;/script&gt;");
assert.equal(escapeMailHtml(sanitizeMailDisplayName(plainAmpersand)), escapeMailHtml(plainAmpersand), "escape once: sanitize does not pre-escape");
assert.notEqual(escapeMailHtml(escapeMailHtml(plainAmpersand)), escapeMailHtml(plainAmpersand), "escaping twice would double-encode; the mailer must not be handed pre-escaped names");

assert.equal(sanitizeMailDisplayName("Acme Inc."), "Acme Inc.", "a plain company name with Inc. is unchanged");
assert.equal(sanitizeMailDisplayName("  Acme   Drilling  "), "Acme Drilling");

const long = "N".repeat(MAIL_DISPLAY_NAME_MAX + 40);
const capped = sanitizeMailDisplayName(long);
assert.equal(capped.length, MAIL_DISPLAY_NAME_MAX, "the 80 cap applies to the final cleaned string");
assert.equal(capped, "N".repeat(MAIL_DISPLAY_NAME_MAX));

const ampersands = "&".repeat(MAIL_DISPLAY_NAME_MAX + 40);
const cappedAmp = sanitizeMailDisplayName(ampersands);
assert.equal(cappedAmp, "&".repeat(MAIL_DISPLAY_NAME_MAX), "cap is after cleanup, before any HTML escape");
assert.equal(cappedAmp.length, MAIL_DISPLAY_NAME_MAX);
assert.ok(escapeMailHtml(cappedAmp).length > MAIL_DISPLAY_NAME_MAX, "escaped HTML may be longer; the display name itself stays at 80");

// F-CC4: NFKC + strip zero-width/bidi/C0 first, then links (IP+path, [.] obfuscation, fullwidth dots, leftovers).
assert.equal(sanitizeMailDisplayName("Acme 192.0.2.10/login Ltd"), "Acme Ltd", "IP host with a path");
assert.equal(sanitizeMailDisplayName("Acme evil\uFF0Eexample Ltd"), "Acme Ltd", "fullwidth dot");
assert.equal(sanitizeMailDisplayName("Acme evil\u3002example Ltd"), "Acme Ltd", "ideographic full stop");
assert.equal(sanitizeMailDisplayName("Acme evil\u200b.example Ltd"), "Acme Ltd", "zero-width in a domain");
assert.equal(sanitizeMailDisplayName("Acme evil[.]example Ltd"), "Acme Ltd", "[.] obfuscation");
assert.doesNotMatch(sanitizeMailDisplayName("Acme \u202eevil.example\u202c Ltd"), /evil/i, "bidi controls dropped");
assert.equal(sanitizeMailDisplayName("Acme /login/reset Ltd"), "Acme Ltd", "path leftover");
assert.equal(sanitizeMailDisplayName("Acme :8443/x Ltd"), "Acme Ltd", "port/path leftover");
assert.equal(sanitizeMailDisplayName("Acme mailto: Ltd"), "Acme Ltd", "mailto: leftover");
assert.equal(sanitizeMailDisplayName("Acme ftp:// /file Ltd"), "Acme Ltd", "ftp leftover and /file");
assert.equal(sanitizeMailDisplayName("Acme b\u00fccher.example Ltd"), "Acme Ltd", "IDN domain");
assert.equal(sanitizeMailDisplayName("Acme\u0000 Co"), "Acme Co", "NUL and other C0 are stripped");
assert.equal(sanitizeMailDisplayName("Acme\u0007 Drilling"), "Acme Drilling", "other C0 stripped");
assert.equal(sanitizeMailDisplayName("Acme Inc."), "Acme Inc.");
assert.equal(sanitizeMailDisplayName("St. Louis Drilling"), "St. Louis Drilling");

console.log("invite mail name sanitise passed: links stripped, 80 cap after cleanup, subject and fields plain text, HTML escaped once at the mailer, F-CC4 forms stripped");
