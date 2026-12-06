// Account mail over Resend (code only; no network). No database needed.
// - Production (NODE_ENV=production or VERCEL_ENV=production) fails closed when RESEND_API_KEY, EMAIL_FROM or the app base URL is missing:
//   a clear server error, never the silent stub.
// - The provider mailer hands a fake transport the right from / to / subject, with absolute links and escaped invite names.
// - The Resend transport sends the documented request (POST https://api.resend.com/emails, Bearer key, JSON) through an INJECTED fetch, with a
//   timeout; provider errors become one generic error and never carry the response body.
// - Nothing logs a code, link, token, key or body. The real transport refuses to start in a test context, and the global fetch is trapped
//   for api.resend.com for the whole run.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { accountMailIsConfigured, getAccountMailer, setAccountMailerForTests, type AccountMail } from "../src/lib/auth/accounts/mailer";
import { renderAccountMail } from "../src/lib/auth/accounts/mail-render";
import { inviteMailSubject } from "../src/lib/auth/accounts/invite-mail";
import {
  createProviderMailer, createResendTransport, createStubMailer, describeAccountMailer, MailConfigError, MailDeliveryError, resolveAccountMailer,
  RESEND_EMAILS_URL, type MailMessage
} from "../src/lib/auth/accounts/mail-transport";

const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: RequestInfo | URL) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
  if (/resend\.com/i.test(url)) throw new Error("TEST TRAP: something tried to reach Resend");
  return realFetch(input);
}) as typeof fetch;

const logs: string[] = [];
for (const level of ["log", "info", "warn", "error", "debug"] as const) {
  const original = console[level].bind(console);
  console[level] = (...args: unknown[]) => { logs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")); void original; };
}

const KEY = "re_test_not_a_real_key_0000";
const FROM = "Gevro <no-reply@gevro.app>";
const BASE = "https://app.example.invalid";
const CODE = "482915";
const TOKEN = "tok_SECRET_link_value_123";
const verifyMail: AccountMail = { kind: "verify_email", to: "ana@example.invalid", code: CODE, linkPath: `/verify-email/link?token=${TOKEN}`, expiresAt: new Date("2026-12-13T12:00:00Z") };
const inviteMail: AccountMail = {
  kind: "invite", to: "bo@example.invalid", companyName: "Acme <b>Drilling</b>", inviterName: "Ana & \"Co\"", linkPath: `/invite/${TOKEN}`, expiresAt: new Date("2026-12-20T12:00:00Z")
};
const secrets = [CODE, TOKEN, KEY, "invited you to join"];

async function main() {
  process.exitCode = 1; // only the last line clears this, so an early silent exit can never pass
  // 1. Production fails closed (missing key / from / base URL), for NODE_ENV and VERCEL_ENV alike.
  const prodBase = { NODE_ENV: "production", RESEND_API_KEY: KEY, EMAIL_FROM: FROM, APP_BASE_URL: BASE };
  for (const [label, env] of [
    ["prod missing RESEND_API_KEY", { ...prodBase, RESEND_API_KEY: "" }],
    ["prod missing EMAIL_FROM", { ...prodBase, EMAIL_FROM: undefined }],
    ["prod missing base URL", { ...prodBase, APP_BASE_URL: undefined }],
    ["VERCEL_ENV=production missing key", { NODE_ENV: "development", VERCEL_ENV: "production", EMAIL_FROM: FROM, APP_BASE_URL: BASE }]
  ] as const) {
    const mailer = resolveAccountMailer(env as unknown as NodeJS.ProcessEnv);
    assert.equal(describeAccountMailer(env as unknown as NodeJS.ProcessEnv).kind, "unconfigured", `${label}: unconfigured`);
    await assert.rejects(() => mailer.send(verifyMail), (error: unknown) => {
      assert.ok(error instanceof MailConfigError, `${label}: MailConfigError`);
      assert.match((error as Error).message, /not configured/i);
      assert.ok(!(error as Error).message.includes(KEY), "error never contains the key");
      return true;
    }, `${label}: send must fail closed, never the stub`);
  }
  // Production with everything set selects Resend (not called here).
  assert.equal(describeAccountMailer(prodBase as unknown as NodeJS.ProcessEnv).kind, "resend");
  assert.equal(describeAccountMailer({ NODE_ENV: "production", VERCEL_ENV: "production", RESEND_API_KEY: KEY, EMAIL_FROM: FROM, VERCEL_PROJECT_PRODUCTION_URL: "app.example.invalid" } as unknown as NodeJS.ProcessEnv).kind, "resend");

  // 2. Dev without a key keeps the stub; a test context NEVER selects the real transport, even with a key.
  assert.equal(describeAccountMailer({ NODE_ENV: "development" } as unknown as NodeJS.ProcessEnv).kind, "stub");
  assert.equal(describeAccountMailer({ NODE_ENV: "test", RESEND_API_KEY: KEY, EMAIL_FROM: FROM, APP_BASE_URL: BASE } as unknown as NodeJS.ProcessEnv).kind, "stub");
  assert.equal(describeAccountMailer({ GEOFIELDS_MC_TEST: "1", RESEND_API_KEY: KEY, EMAIL_FROM: FROM, APP_BASE_URL: BASE } as unknown as NodeJS.ProcessEnv).kind, "stub");
  assert.throws(() => createResendTransport({ apiKey: KEY, env: { NODE_ENV: "test" } as unknown as NodeJS.ProcessEnv }), /test/i, "the real transport refuses a test context");
  // 2b. S-b: a *_TEST=1 flag never disables mail in production (NODE_ENV or VERCEL_ENV), so prod still uses Resend or fails closed.
  const flags = { GEOFIELDS_MC_TEST: "1", SOME_OTHER_TEST: "1" };
  const prodFull = { RESEND_API_KEY: KEY, EMAIL_FROM: FROM, APP_BASE_URL: BASE };
  for (const prodEnv of [{ NODE_ENV: "production" }, { NODE_ENV: "development", VERCEL_ENV: "production" }, { NODE_ENV: "test", VERCEL_ENV: "production" }]) {
    const full = { ...prodEnv, ...flags, ...prodFull } as unknown as NodeJS.ProcessEnv;
    assert.equal(describeAccountMailer(full).kind, "resend", `prod with test flags and full config uses Resend (${JSON.stringify(prodEnv)})`);
    assert.equal(resolveAccountMailer(full).kind, "resend", "resolved mailer is Resend, not the stub");
    assert.doesNotThrow(() => createResendTransport({ apiKey: KEY, env: full }), "the real transport starts in production despite a test flag");
    const bare = { ...prodEnv, ...flags } as unknown as NodeJS.ProcessEnv;
    assert.equal(describeAccountMailer(bare).kind, "unconfigured", "prod with test flags and no config fails closed, never the stub");
    await assert.rejects(() => resolveAccountMailer(bare).send(verifyMail), MailConfigError);
  }
  assert.equal(describeAccountMailer({ NODE_ENV: "development", ...flags, ...prodFull } as unknown as NodeJS.ProcessEnv).kind, "stub", "outside production a test flag still means stub");
  // The default app mailer in this process is not Resend.
  setAccountMailerForTests(null);
  assert.equal(accountMailIsConfigured(), false, "no provider in this test process");
  await getAccountMailer().send(verifyMail);

  // 3. Fake transport: from / to / subject, absolute links, escaped invite names, the code in the verify mail.
  const sent: MailMessage[] = [];
  const fake = createProviderMailer({ from: FROM, baseUrl: BASE, transport: { async deliver(m: MailMessage) { sent.push(m); } } });
  await fake.send(inviteMail);
  await fake.send(verifyMail);
  assert.equal(sent.length, 2);
  assert.deepEqual({ from: sent[0].from, to: sent[0].to, subject: sent[0].subject }, { from: FROM, to: "bo@example.invalid", subject: inviteMailSubject({ companyName: "Acme <b>Drilling</b>" }) });
  assert.equal(sent[0].template, "invite");
  assert.ok(sent[0].text.includes(`${BASE}/invite/${TOKEN}`), "invite text has the absolute link");
  assert.ok(sent[0].html.includes(`${BASE}/invite/${TOKEN}`), "invite html has the absolute link");
  assert.ok(!sent[0].html.includes("<b>") && !/Ana & "Co"/.test(sent[0].html), "invite html escapes names once");
  assert.ok(sent[0].html.includes("Ana &amp; &quot;Co&quot;"), "html-escaped inviter name");
  assert.ok(!/&lt;|&amp;|&quot;/.test(sent[0].subject), "subject stays plain text, not pre-escaped");
  assert.deepEqual({ from: sent[1].from, to: sent[1].to, template: sent[1].template }, { from: FROM, to: "ana@example.invalid", template: "verify_email" });
  assert.match(sent[1].subject, /verif/i);
  assert.ok(sent[1].text.includes(CODE) && sent[1].text.includes(`${BASE}/verify-email/link?token=${TOKEN}`), "verify mail carries code and absolute link");
  for (const m of [renderAccountMail({ kind: "password_reset", to: "x@example.invalid", linkPath: "/reset-password?token=t", expiresAt: new Date() }, BASE),
    renderAccountMail({ kind: "signup_existing", to: "x@example.invalid" }, BASE),
    renderAccountMail({ kind: "security_notice", to: "x@example.invalid", event: "2fa_enabled" }, BASE)]) {
    assert.ok(m.subject && m.text && m.html, `${m.template} renders`);
  }

  // 4. Resend request shape through an injected fetch.
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const okFetch = (async (url: string, init: RequestInit) => { calls.push({ url, init }); return new Response(JSON.stringify({ id: "email_1" }), { status: 200 }); }) as unknown as typeof fetch;
  const resend = createResendTransport({ apiKey: KEY, fetchImpl: okFetch, timeoutMs: 5000 });
  const viaResend = createProviderMailer({ from: FROM, baseUrl: BASE, transport: resend });
  await viaResend.send(verifyMail);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://api.resend.com/emails");
  assert.equal(RESEND_EMAILS_URL, "https://api.resend.com/emails");
  assert.equal(calls[0].init.method, "POST");
  const headers = new Headers(calls[0].init.headers);
  assert.equal(headers.get("authorization"), `Bearer ${KEY}`);
  assert.equal(headers.get("content-type"), "application/json");
  assert.ok(calls[0].init.signal instanceof AbortSignal, "request has a timeout signal");
  const body = JSON.parse(String(calls[0].init.body));
  assert.deepEqual(Object.keys(body).sort(), ["from", "html", "subject", "text", "to"]);
  assert.deepEqual({ from: body.from, to: body.to }, { from: FROM, to: ["ana@example.invalid"] });
  assert.ok(String(body.text).includes(CODE));

  // 5. Provider errors: one generic error, no response body; network error and timeout too.
  const leaky = "PROVIDER_BODY_validation_error_with_details";
  const failing = createProviderMailer({ from: FROM, baseUrl: BASE, transport: createResendTransport({ apiKey: KEY, fetchImpl: (async () => new Response(leaky, { status: 422 })) as unknown as typeof fetch }) });
  const thrown = createProviderMailer({ from: FROM, baseUrl: BASE, transport: createResendTransport({ apiKey: KEY, fetchImpl: (async () => { throw new TypeError(`fetch failed ${leaky}`); }) as unknown as typeof fetch }) });
  const slow = createProviderMailer({
    from: FROM, baseUrl: BASE,
    transport: createResendTransport({ apiKey: KEY, timeoutMs: 20, fetchImpl: ((_u: string, init: RequestInit) => new Promise((_r, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))))) as unknown as typeof fetch })
  });
  for (const [label, mailer] of [["422", failing], ["network", thrown], ["timeout", slow]] as const) {
    await assert.rejects(() => mailer.send(inviteMail), (error: unknown) => {
      assert.ok(error instanceof MailDeliveryError, `${label}: MailDeliveryError`);
      assert.equal((error as Error).message, "Email could not be sent.");
      assert.ok(!JSON.stringify(error).includes(leaky) && !String((error as Error).stack).includes(leaky), `${label}: no provider body`);
      return true;
    });
  }

  // 6. Stub keeps metadata only.
  const stub = createStubMailer({ env: { NODE_ENV: "development" } as unknown as NodeJS.ProcessEnv });
  await stub.send(verifyMail);
  await stub.send(inviteMail);
  assert.deepEqual(stub.recorded(), [{ to: "ana@example.invalid", template: "verify_email" }, { to: "bo@example.invalid", template: "invite" }]);

  // 7. Logs never carry a code, link, token, key, provider body or mail body.
  const joined = logs.join("\n");
  for (const secret of [...secrets, leaky]) assert.ok(!joined.includes(secret), `logs must not contain ${secret}`);
  assert.ok(logs.some((l) => /verify_email/.test(l) || /invite/.test(l)), "metadata is logged");

  // 8. Wiring: invite and verify-code mail go through getAccountMailer; .env.example has placeholders only.
  assert.match(readFileSync("src/lib/invites.ts", "utf8"), /(getAccountMailer\(\)\.send|sendAccountMailQuietly)\(\{ kind: "invite"/);
  assert.match(readFileSync("src/lib/auth/accounts/email-verification.ts", "utf8"), /(getAccountMailer\(\)\.send|sendAccountMailQuietly)\(\{ kind: "verify_email"/);
  assert.match(readFileSync("src/lib/auth/accounts/mailer.ts", "utf8"), /resolveAccountMailer\(process\.env\)/);
  const example = readFileSync(".env.example", "utf8");
  assert.match(example, /^RESEND_API_KEY=$/m);
  assert.match(example, /^EMAIL_FROM="Gevro <no-reply@gevro\.app>"$/m);
  assert.match(example, /^APP_BASE_URL=$/m);
  const pkg = JSON.parse(readFileSync("package.json", "utf8"));
  assert.ok(!("resend" in { ...pkg.dependencies, ...pkg.devDependencies }), "no resend package");

  globalThis.fetch = realFetch;
  process.exitCode = 0;
  process.stdout.write("Resend mail transport passed: prod fails closed without key/from/base URL; fake transport gets from/to/subject; Resend request shape via injected fetch; generic errors; no secrets in logs; no network.\n");
}

main().catch((error) => { process.stderr.write(String(error?.stack || error) + "\n"); process.exitCode = 1; });
