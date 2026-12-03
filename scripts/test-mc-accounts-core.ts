// Accounts auth core (spec multi-company.md 3.1-3.3, section 10 item 4 library part): passwords, TOTP (RFC 6238
// vectors), secret encryption, recovery codes, email verification (code + link, ticket rule, attempt cap even in
// parallel, resend limits), signup outcomes, 2FA enrolment/login/disable, login sessions, membership choice and the
// 2FA requirement, and Google OIDC against a mocked IdP (PKCE request, token exchange, signature/iss/aud/nonce/exp
// checks, account resolution steps 1-5). The mailer is captured; no secret may reach a log line.
// Local disposable Postgres only.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { SignJWT, createLocalJWKSet, exportJWK, generateKeyPair } from "jose";

import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";

async function main() {
  assertMcTestDatabaseUrl();
  process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  process.env.VERIFY_CODE_PEPPER = randomBytes(32).toString("hex");
  const logged: string[] = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const) {
    const original = console[level].bind(console);
    console[level] = (...args: unknown[]) => { logged.push(args.map(String).join(" ")); if (level === "error") original(...args); };
  }
  const db = new PrismaClient();
  const secrets: string[] = [];
  try {
    const pw = await import("../src/lib/auth/accounts/passwords");
    const totp = await import("../src/lib/auth/accounts/totp");
    const rc = await import("../src/lib/auth/accounts/recovery-codes");
    const ev = await import("../src/lib/auth/accounts/email-verification");
    const acc = await import("../src/lib/auth/accounts/accounts");
    const tf = await import("../src/lib/auth/accounts/two-factor");
    const ls = await import("../src/lib/auth/accounts/login-sessions");
    const ms = await import("../src/lib/auth/accounts/memberships");
    const g = await import("../src/lib/auth/accounts/google");
    const { setAccountMailerForTests, unconfiguredResendMailer } = await import("../src/lib/auth/accounts/mailer");
    type Mail = import("../src/lib/auth/accounts/mailer").AccountMail;
    const mail: Mail[] = [];
    setAccountMailerForTests({ async send(m) { mail.push(m); } });
    await assert.rejects(() => unconfiguredResendMailer.send({ kind: "signup_existing", to: "x@example.invalid" }), /not configured/);

    // Passwords.
    assert.equal(pw.passwordProblem("short-pw1"), "too_short");
    assert.equal(pw.passwordProblem("Password123"), "too_common");
    assert.equal(pw.passwordProblem("aaaaaaaaaaaa"), "too_common");
    assert.equal(pw.passwordProblem("é".repeat(40)), "too_long", "over 72 bytes");
    assert.equal(pw.passwordProblem("correct horse battery"), null);
    assert.equal(await pw.verifyAccountPassword("whatever-it-is", null), false, "no hash: dummy compare, false");
    const h = await pw.hashAccountPassword("correct horse battery");
    assert.equal(await pw.verifyAccountPassword("correct horse battery", h), true);
    await assert.rejects(pw.hashAccountPassword("123456789"), /at least 10/);

    // TOTP: RFC 6238 SHA-1 vectors (last 6 of the 8-digit values).
    const rfc = totp.base32Encode(Buffer.from("12345678901234567890"));
    assert.equal(rfc, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    for (const [t, code] of [[59, "287082"], [1111111109, "081804"], [1234567890, "005924"], [2000000000, "279037"]] as const) {
      assert.equal(totp.totpCode(rfc, t * 1000), code, `RFC 6238 T=${t}`);
    }
    const at = 1_800_000_000_000;
    const step = totp.totpStep(at);
    assert.equal(totp.verifyTotp(rfc, totp.totpCode(rfc, at), null, at), step);
    assert.equal(totp.verifyTotp(rfc, totp.totpCode(rfc, at - 30_000), null, at), step - 1, "one step back ok");
    assert.equal(totp.verifyTotp(rfc, totp.totpCode(rfc, at - 60_000), null, at), null, "two steps back refused");
    assert.equal(totp.verifyTotp(rfc, totp.totpCode(rfc, at), step, at), null, "replay of the same step refused");
    const enc = totp.encryptTotpSecret(rfc);
    assert.ok(!enc.includes(rfc));
    assert.equal(totp.decryptTotpSecret(enc), rfc);
    const parts = enc.split(".");
    parts[3] = Buffer.from("tampered!!").toString("base64url");
    assert.throws(() => totp.decryptTotpSecret(parts.join(".")), "GCM tag catches tampering");
    const savedKey = process.env.TOTP_ENC_KEY;
    process.env.TOTP_ENC_KEY = "short";
    assert.throws(() => totp.encryptTotpSecret(rfc), /32 bytes/);
    process.env.TOTP_ENC_KEY = savedKey;

    // Accounts and memberships fixtures.
    const A = "cmp_geofields";
    const B = "cmp_mc_core_b";
    await db.company.create({ data: { id: B, name: "Core B", code: "core-b", status: "ACTIVE", blobPrefix: `c/${B}/` } });
    const mkAccount = (email: string, extra: Record<string, unknown> = {}) => db.account.create({ data: { email, firstName: "Syn", surname: "Thetic", ...extra } });
    const mkMember = (companyId: string, accountId: string, role: "ADMIN" | "MANAGER" | "FIELD", extra: Record<string, unknown> = {}) =>
      db.user.create({ data: { companyId, accountId, email: `${accountId}@m.invalid`, fullName: "Syn Thetic", passwordHash: "x", role, ...extra } });

    // Signup outcomes + email verification.
    const ticket = "signup-ticket-" + randomBytes(16).toString("hex");
    assert.equal(acc.normaliseAccountEmail("  New.Person@Example.INVALID "), "new.person@example.invalid");
    assert.equal(await acc.registerAccount({ email: "new.person@example.invalid", firstName: "New", surname: "Person", password: "correct horse battery", ticket }), "created");
    const newAcct = await db.account.findUniqueOrThrow({ where: { email: "new.person@example.invalid" } });
    assert.equal(newAcct.emailVerifiedAt, null);
    const firstMail = mail.at(-1)!;
    assert.equal(firstMail.kind, "verify_email");
    const v1 = firstMail as Extract<Mail, { kind: "verify_email" }>;
    secrets.push(v1.code, v1.linkPath);
    const row1 = await db.accountToken.findFirstOrThrow({ where: { accountId: newAcct.id } });
    assert.ok(row1.codeHash && row1.codeHash !== v1.code && !row1.codeHash.includes(v1.code), "code stored as HMAC only");
    assert.equal(Math.round((row1.expiresAt.getTime() - row1.sentAt.getTime()) / 60000), 15);
    assert.equal((await ev.issueEmailVerification(newAcct.id)).ok, false, "re-send within 60 s refused");
    assert.equal(await acc.registerAccount({ email: "new.person@example.invalid", firstName: "X", surname: "Y", password: "another long pass", ticket: "other" }), "resent_unverified", "unverified: same answer path, nothing else changes");
    // ...the 60 s gap also applies to that re-send (no second row yet).
    assert.equal(await db.accountToken.count({ where: { accountId: newAcct.id } }), 1);

    // Wrong codes: 5 tries per row even in parallel, then burned (the right code no longer works).
    const wrong = v1.code === "000000" ? "111111" : "000000";
    const results = await Promise.all(Array.from({ length: 8 }, () => ev.verifyEmailCode(newAcct.id, wrong, ticket)));
    assert.ok(results.every((r) => !r.ok));
    assert.equal((await db.accountToken.findUniqueOrThrow({ where: { id: row1.id } })).attempts, 5, "attempts capped at 5 under parallel guesses");
    assert.equal((await ev.verifyEmailCode(newAcct.id, v1.code, ticket)).ok, false, "burned row: even the right code fails");

    // New send (later): revokes the old row; right code + matching ticket verifies and keeps the password.
    const later = new Date(Date.now() + 2 * 60_000);
    assert.equal((await ev.issueEmailVerification(newAcct.id, { ticket, now: later })).ok, true);
    const v2 = mail.at(-1) as Extract<Mail, { kind: "verify_email" }>;
    secrets.push(v2.code, v2.linkPath);
    assert.ok((await db.accountToken.findUniqueOrThrow({ where: { id: row1.id } })).revokedAt, "previous row revoked");
    const ok2 = await ev.verifyEmailCode(newAcct.id, v2.code, ticket, later);
    assert.deepEqual(ok2, { ok: true, accountId: newAcct.id, requiresNewPassword: false });
    const verified = await db.accountToken.findFirstOrThrow({ where: { accountId: newAcct.id, usedAt: { not: null } } });
    assert.ok(verified);
    const afterVerify = await db.account.findUniqueOrThrow({ where: { id: newAcct.id } });
    assert.ok(afterVerify.emailVerifiedAt && afterVerify.passwordHash, "same browser: password kept");
    assert.equal((await ev.verifyEmailCode(newAcct.id, v2.code, ticket, later)).ok, false, "single use");
    assert.equal(await acc.registerAccount({ email: "new.person@example.invalid", firstName: "X", surname: "Y", password: "another long pass", ticket }), "notified_existing");
    assert.equal(mail.at(-1)!.kind, "signup_existing");

    // Squatter: someone signed up with the victim's address; the victim verifies by link from another browser.
    await acc.registerAccount({ email: "victim@example.invalid", firstName: "Sq", surname: "Uatter", password: "squatter chosen pw", ticket: "squatter-ticket" });
    const victim = await db.account.findUniqueOrThrow({ where: { email: "victim@example.invalid" } });
    const squatSession = await ls.createLoginSession({ accountId: victim.id, membershipId: null, amr: ["pwd"] });
    const vl = mail.at(-1) as Extract<Mail, { kind: "verify_email" }>;
    secrets.push(vl.code, vl.linkPath);
    const linkToken = new URLSearchParams(vl.linkPath.split("?")[1]).get("token")!;
    const byLink = await ev.verifyEmailLink(linkToken, null);
    assert.deepEqual(byLink, { ok: true, accountId: victim.id, requiresNewPassword: true });
    const victimAfter = await db.account.findUniqueOrThrow({ where: { id: victim.id } });
    assert.equal(victimAfter.passwordHash, null, "the squatter's password does not survive");
    assert.equal(victimAfter.sessionVersion, victim.sessionVersion + 1);
    assert.ok((await db.loginSession.findUniqueOrThrow({ where: { id: squatSession.id } })).revokedAt, "squatter's session revoked");
    assert.equal((await ev.verifyEmailLink(linkToken, null)).ok, false, "link single use");
    assert.equal((await ev.verifyEmailLink("x".repeat(43), null)).ok, false);

    // Resend caps: 5 per hour.
    const capAcct = await mkAccount("cap@example.invalid");
    for (let i = 0; i < 5; i++) assert.equal((await ev.issueEmailVerification(capAcct.id, { now: new Date(Date.now() + i * 61_000) })).ok, true);
    assert.deepEqual(await ev.issueEmailVerification(capAcct.id, { now: new Date(Date.now() + 6 * 61_000) }), { ok: false, reason: "too_many" });
    for (const m of mail.filter((m) => m.kind === "verify_email")) secrets.push((m as Extract<Mail, { kind: "verify_email" }>).code, (m as Extract<Mail, { kind: "verify_email" }>).linkPath);

    // Recovery codes.
    const rAcct = await mkAccount("recovery@example.invalid");
    const codes = await rc.replaceRecoveryCodes(rAcct.id);
    secrets.push(...codes);
    assert.equal(codes.length, 10);
    assert.equal(new Set(codes).size, 10);
    assert.ok((await db.accountRecoveryCode.findMany({ where: { accountId: rAcct.id } })).every((r) => !codes.includes(r.codeHash)));
    assert.equal(await rc.consumeRecoveryCode(rAcct.id, codes[0].toUpperCase().replaceAll("-", " ")), true, "normalised");
    assert.equal(await rc.consumeRecoveryCode(rAcct.id, codes[0]), false, "single use");

    // 2FA enrolment, login step and disable.
    const admin = await mkAccount("admin2fa@example.invalid", { emailVerifiedAt: new Date(), passwordHash: h });
    const adminMember = await mkMember(A, admin.id, "ADMIN");
    const fieldMember = await mkMember(B, admin.id, "FIELD");
    const live = await ls.createLoginSession({ accountId: admin.id, membershipId: adminMember.id, amr: ["pwd"] });
    const unverifiedAdmin = await mkAccount("unverified.admin@example.invalid", { passwordHash: h });
    await assert.rejects(tf.beginTotpEnrollment(unverifiedAdmin.id, "jti-x"), tf.EmailVerificationRequiredError, "mailbox proof before enrolment (Sentinel must-fix 3)");
    const begun = await tf.beginTotpEnrollment(admin.id, live.id);
    assert.equal(begun.alreadyEnrolled, false);
    if (begun.alreadyEnrolled) throw new Error("unreachable");
    secrets.push(begun.secret, begun.otpauthUri, begun.ticket);
    assert.equal((await db.account.findUniqueOrThrow({ where: { id: admin.id } })).totpSecretEnc, null, "nothing stored before confirmation");
    const now0 = Date.now();
    assert.equal(await tf.confirmTotpEnrollment(admin.id, live.id, begun.ticket, "000000" === totp.totpCode(begun.secret, now0) ? "111111" : "000000", now0), null);
    assert.equal(await tf.confirmTotpEnrollment(fieldMember.id, live.id, begun.ticket, totp.totpCode(begun.secret, now0), now0), null, "ticket bound to its account");
    const otherSession = await ls.createLoginSession({ accountId: admin.id, membershipId: adminMember.id, amr: ["pwd"] });
    assert.equal(await tf.confirmTotpEnrollment(admin.id, otherSession.id, begun.ticket, totp.totpCode(begun.secret, now0), now0), null, "ticket bound to the enrolling session (jti)");
    const adminCodes = await tf.confirmTotpEnrollment(admin.id, live.id, begun.ticket, totp.totpCode(begun.secret, now0), now0);
    assert.ok(adminCodes && adminCodes.length === 10);
    secrets.push(...adminCodes!);
    const enrolled = await db.account.findUniqueOrThrow({ where: { id: admin.id } });
    assert.ok(enrolled.totpEnrolledAt && enrolled.totpSecretEnc && !enrolled.totpSecretEnc.includes(begun.secret), "secret stored encrypted");
    assert.equal(enrolled.sessionVersion, admin.sessionVersion + 1, "enrolment bumps the account counter");
    assert.ok((await db.loginSession.findUniqueOrThrow({ where: { id: live.id } })).revokedAt, "and ends existing sessions");
    assert.equal(mail.at(-1)!.kind, "security_notice");
    // Login step: a TOTP for a later step; the same code again (replay) and in parallel: one winner.
    const now1 = now0 + 60_000;
    const c1 = totp.totpCode(begun.secret, now1);
    const par = await Promise.all(Array.from({ length: 6 }, () => tf.verifySecondFactor(admin.id, c1, now1)));
    assert.equal(par.filter((r) => r.ok).length, 1, "a TOTP step is accepted once, even in parallel");
    assert.equal((await tf.verifySecondFactor(admin.id, c1, now1)).ok, false, "replay refused");
    const svBefore = (await db.account.findUniqueOrThrow({ where: { id: admin.id } })).sessionVersion;
    assert.deepEqual(await tf.verifySecondFactor(admin.id, adminCodes![3], now1), { ok: true, method: "recovery" });
    assert.equal((await db.account.findUniqueOrThrow({ where: { id: admin.id } })).sessionVersion, svBefore + 1, "recovery code use bumps sv");
    assert.equal((await tf.verifySecondFactor(admin.id, adminCodes![3], now1)).ok, false, "recovery code single use");
    assert.equal(await tf.disableTotp(admin.id), "required", "cannot disable while an Admin membership needs it");
    await db.user.update({ where: { id: adminMember.id }, data: { role: "FIELD" } });
    assert.equal(await tf.disableTotp(admin.id), "disabled");
    const disabled = await db.account.findUniqueOrThrow({ where: { id: admin.id } });
    assert.deepEqual([disabled.totpEnrolledAt, disabled.totpSecretEnc, await db.accountRecoveryCode.count({ where: { accountId: admin.id } })], [null, null, 0]);
    await db.user.update({ where: { id: adminMember.id }, data: { role: "ADMIN" } });

    // Login sessions.
    const s1 = await ls.createLoginSession({ accountId: admin.id, membershipId: adminMember.id, amr: ["pwd", "totp", "pwd"] });
    assert.deepEqual(s1.amr, ["pwd", "totp"]);
    assert.equal(Math.round((s1.expiresAt.getTime() - Date.now()) / 3600_000), 8, "8-hour sessions");
    const s2 = await ls.createLoginSession({ accountId: admin.id, membershipId: fieldMember.id, amr: ["pwd"] });
    assert.equal(await ls.revokeMembershipSessions(adminMember.id), 1, "removal ends only that membership's sessions");
    assert.equal((await db.loginSession.findUniqueOrThrow({ where: { id: s2.id } })).revokedAt, null);
    const svBeforeEverywhere = (await db.account.findUniqueOrThrow({ where: { id: admin.id } })).sessionVersion;
    await ls.logoutEverywhere(admin.id);
    assert.ok((await db.loginSession.findUniqueOrThrow({ where: { id: s2.id } })).revokedAt);
    assert.equal((await db.account.findUniqueOrThrow({ where: { id: admin.id } })).sessionVersion, svBeforeEverywhere + 1);

    // Membership choice (spec 3.1 step 3) and the 2FA requirement (3.1/3.2).
    const list = await ms.listAccountMemberships(admin.id);
    assert.deepEqual(list.map((m) => m.id).sort(), [adminMember.id, fieldMember.id].sort());
    assert.deepEqual(ms.chooseMembership(list, null), { kind: "picker" }, "two usable, no last one: picker");
    assert.deepEqual(ms.chooseMembership(list, fieldMember.id), { kind: "membership", membershipId: fieldMember.id });
    await db.user.update({ where: { id: fieldMember.id }, data: { status: "REMOVED", isActive: false, removedAt: new Date(), sessionVersion: { increment: 1 } } });
    assert.deepEqual(ms.chooseMembership(await ms.listAccountMemberships(admin.id), fieldMember.id), { kind: "membership", membershipId: adminMember.id }, "removed membership is never chosen");
    await db.company.update({ where: { id: A }, data: { status: "SUSPENDED" } });
    assert.deepEqual(ms.chooseMembership(await ms.listAccountMemberships(admin.id), null), { kind: "none" }, "no default company, no fallback");
    await db.company.update({ where: { id: A }, data: { status: "ACTIVE" } });
    assert.equal(ms.needsTwoFactorEnrollment({ role: "ADMIN", amr: ["pwd"], totpEnrolledAt: null }), true);
    assert.equal(ms.needsTwoFactorEnrollment({ role: "MANAGER", amr: ["pwd"], totpEnrolledAt: null }), true);
    assert.equal(ms.needsTwoFactorEnrollment({ role: "ADMIN", amr: ["pwd", "totp"], totpEnrolledAt: new Date() }), false);
    assert.equal(ms.needsTwoFactorEnrollment({ role: "FIELD", amr: ["pwd"], totpEnrolledAt: null }), false);
    delete process.env.REQUIRE_TOTP_FOR_GOOGLE_ADMINS;
    assert.equal(ms.needsTwoFactorEnrollment({ role: "ADMIN", amr: ["google"], totpEnrolledAt: null }), true, "unset: Google Admin must have TOTP");
    assert.equal(ms.needsTwoFactorEnrollment({ role: "MANAGER", amr: ["google"], totpEnrolledAt: null }), true, "unset: Google Manager must have TOTP");
    assert.equal(ms.needsTwoFactorEnrollment({ role: "ADMIN", amr: ["google"], totpEnrolledAt: new Date() }), false, "enrolled Google Admin needs no enrolment");
    // Sentinel must-fix 2: enrolled is not enough; the session must have passed the code.
    assert.equal(ms.secondFactorState({ role: "ADMIN", amr: ["google"], totpEnrolledAt: new Date() }), "verify", "enrolled Google-only Admin session is not accepted");
    assert.equal(ms.secondFactorState({ role: "MANAGER", amr: ["pwd"], totpEnrolledAt: new Date() }), "verify", "enrolled password-only Manager session is not accepted");
    assert.equal(ms.secondFactorState({ role: "ADMIN", amr: ["google", "totp"], totpEnrolledAt: new Date() }), "ok");
    assert.equal(ms.secondFactorState({ role: "ADMIN", amr: ["pwd", "totp"], totpEnrolledAt: null }), "enroll", "totp in amr without an enrolled authenticator");
    assert.equal(ms.secondFactorState({ role: "OFFICE", amr: ["pwd"], totpEnrolledAt: new Date() }), "ok");
    assert.equal(ms.needsTwoFactorEnrollment({ role: "FIELD", amr: ["google"], totpEnrolledAt: null }), false, "Field is not required");
    process.env.REQUIRE_TOTP_FOR_GOOGLE_ADMINS = "";
    assert.equal(ms.needsTwoFactorEnrollment({ role: "ADMIN", amr: ["google"], totpEnrolledAt: null }), true, "empty env still on");
    process.env.REQUIRE_TOTP_FOR_GOOGLE_ADMINS = "false";
    assert.equal(ms.needsTwoFactorEnrollment({ role: "ADMIN", amr: ["google"], totpEnrolledAt: null }), false, "explicit false turns Google TOTP off");
    assert.equal(ms.secondFactorState({ role: "ADMIN", amr: ["google"], totpEnrolledAt: new Date() }), "ok", "explicit false: Google session accepted");
    assert.equal(ms.secondFactorState({ role: "ADMIN", amr: ["pwd"], totpEnrolledAt: new Date() }), "verify", "explicit false never exempts password sessions");
    delete process.env.REQUIRE_TOTP_FOR_GOOGLE_ADMINS;

    // Google OIDC against a mocked IdP.
    const { publicKey, privateKey } = await generateKeyPair("RS256");
    const jwk = { ...(await exportJWK(publicKey)), kid: "k1", alg: "RS256", use: "sig" };
    const other = await generateKeyPair("RS256");
    const config: Parameters<typeof g.createAuthorizationRequest>[0] = {
      clientId: "client-123.apps.example", clientSecret: "synthetic-client-secret", redirectUri: "http://localhost/api/auth/google/callback",
      issuers: ["https://accounts.google.com", "accounts.google.com"], authorizationEndpoint: "https://idp.example/auth", tokenEndpoint: "https://idp.example/token",
      jwks: createLocalJWKSet({ keys: [jwk] })
    };
    assert.equal(g.googleConfigFromEnv({} as NodeJS.ProcessEnv), null, "off without config");
    const req = g.createAuthorizationRequest(config);
    const url = new URL(req.url);
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.equal(url.searchParams.get("scope"), "openid email profile");
    assert.equal(url.searchParams.get("redirect_uri"), config.redirectUri);
    assert.ok(url.searchParams.get("state") === req.state && url.searchParams.get("nonce") === req.nonce && !req.url.includes(req.codeVerifier));
    const idToken = async (claims: Record<string, unknown>, opts: { key?: CryptoKey; iss?: string; aud?: string; exp?: string } = {}) =>
      new SignJWT({ nonce: req.nonce, ...claims }).setProtectedHeader({ alg: "RS256", kid: "k1" }).setIssuer(opts.iss ?? "https://accounts.google.com")
        .setAudience(opts.aud ?? config.clientId).setIssuedAt().setExpirationTime(opts.exp ?? "5m").sign(opts.key ?? privateKey);
    let lastBody = "";
    const fetchWith = (token: string, status = 200): typeof fetch => (async (_input: RequestInfo | URL, init?: RequestInit) => {
      lastBody = String(init?.body ?? "");
      return new Response(JSON.stringify({ id_token: token, access_token: "synthetic" }), { status, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
    const exchange = (token: string, over: Partial<{ nonce: string; status: number }> = {}) =>
      g.exchangeAndVerify(config, { code: "auth-code", codeVerifier: req.codeVerifier, nonce: over.nonce ?? req.nonce }, fetchWith(token, over.status));
    const good = { sub: "google-sub-1", email: "G.User@Example.invalid", email_verified: true, given_name: "Gee", family_name: "User" };
    const claims = await exchange(await idToken(good));
    assert.deepEqual(claims, { sub: "google-sub-1", email: "g.user@example.invalid", emailVerified: true, givenName: "Gee", familyName: "User", name: null });
    const body = new URLSearchParams(lastBody);
    assert.deepEqual([body.get("grant_type"), body.get("code_verifier"), body.get("redirect_uri")], ["authorization_code", req.codeVerifier, config.redirectUri], "PKCE verifier sent server-side");
    assert.equal(await exchange(await idToken(good, { key: other.privateKey })), null, "bad signature");
    assert.equal(await exchange(await idToken(good, { iss: "https://evil.example" })), null, "wrong issuer");
    assert.equal(await exchange(await idToken(good, { aud: "someone-else" })), null, "wrong audience");
    assert.equal(await exchange(await idToken(good, { exp: "-1m" })), null, "expired");
    assert.equal(await exchange(await idToken(good), { nonce: "other-nonce" }), null, "nonce mismatch");
    assert.equal(await exchange(await idToken(good), { status: 400 }), null, "token endpoint error");

    // Resolution steps.
    const step3 = await g.resolveGoogleAccount(claims!);
    assert.equal(step3.ok && step3.outcome, "created");
    const gAcct = await db.account.findUniqueOrThrow({ where: { email: "g.user@example.invalid" } });
    assert.deepEqual([gAcct.passwordHash, !!gAcct.emailVerifiedAt, gAcct.firstName, gAcct.surname], [null, true, "Gee", "User"], "verified, password-less");
    const step1 = await g.resolveGoogleAccount({ ...claims!, email: "changed@example.invalid" });
    assert.deepEqual(step1, { ok: true, accountId: gAcct.id, outcome: "signed_in" }, "matched on sub, not email");
    assert.equal((await db.account.findUniqueOrThrow({ where: { id: gAcct.id } })).email, "g.user@example.invalid", "token email never rewrites Account.email");
    assert.deepEqual(await g.resolveGoogleAccount({ ...claims!, sub: "google-sub-2", email: "nobody@example.invalid", emailVerified: false }), { ok: false }, "unverified Google email: nothing created");
    assert.equal(await db.account.count({ where: { email: "nobody@example.invalid" } }), 0);
    assert.deepEqual(await g.resolveGoogleAccount({ ...claims!, sub: "google-sub-3", email: "new.person@example.invalid", emailVerified: false }), { ok: false }, "unverified Google email never attaches to an existing account");
    // Step 4: verified email of an existing verified account -> link, sv bump, notice; password kept.
    const before4 = await db.account.findUniqueOrThrow({ where: { email: "new.person@example.invalid" } });
    const step4 = await g.resolveGoogleAccount({ ...claims!, sub: "google-sub-4", email: "new.person@example.invalid" });
    assert.deepEqual(step4, { ok: true, accountId: before4.id, outcome: "linked" });
    const after4 = await db.account.findUniqueOrThrow({ where: { id: before4.id } });
    assert.equal(after4.sessionVersion, before4.sessionVersion + 1);
    assert.equal(after4.passwordHash, before4.passwordHash, "verified account keeps its password");
    assert.equal(mail.at(-1)!.kind, "security_notice");
    // Step 4 on an UNVERIFIED account (squatter): password cleared, sessions revoked, verified.
    await acc.registerAccount({ email: "squatted@example.invalid", firstName: "Sq", surname: "U", password: "squatter chosen pw2", ticket: "t2" });
    for (const m of mail.filter((m) => m.kind === "verify_email")) secrets.push((m as Extract<Mail, { kind: "verify_email" }>).code, (m as Extract<Mail, { kind: "verify_email" }>).linkPath);
    const squatted = await db.account.findUniqueOrThrow({ where: { email: "squatted@example.invalid" } });
    const squatLive = await ls.createLoginSession({ accountId: squatted.id, membershipId: null, amr: ["pwd"] });
    const take = await g.resolveGoogleAccount({ ...claims!, sub: "google-sub-5", email: "squatted@example.invalid" });
    assert.equal(take.ok && take.outcome, "linked");
    const tookOver = await db.account.findUniqueOrThrow({ where: { id: squatted.id } });
    assert.ok(tookOver.passwordHash === null && tookOver.emailVerifiedAt, "earlier password holder locked out");
    assert.ok((await db.loginSession.findUniqueOrThrow({ where: { id: squatLive.id } })).revokedAt);
    // Block 7 (Sentinel should-fix): the squatter's live verification code/link dies with the takeover.
    assert.equal(await db.accountToken.count({ where: { accountId: squatted.id, kind: "VERIFY_EMAIL", usedAt: null, revokedAt: null } }), 0, "no live VERIFY_EMAIL row after the takeover");
    assert.ok(await db.accountToken.count({ where: { accountId: squatted.id, kind: "VERIFY_EMAIL", revokedAt: { not: null } } }) >= 1, "the squatter's row is revoked");
    const squatMail = mail.filter((m): m is Extract<Mail, { kind: "verify_email" }> => m.kind === "verify_email" && m.to === "squatted@example.invalid").at(-1)!;
    assert.equal((await ev.verifyEmailCode(squatted.id, squatMail.code, "t2", new Date(), {})).ok, false, "the squatter's code no longer verifies or signs anyone in");
    // Sentinel should-fix 2: an unverified account WITH memberships (migrated staff) is verified by migration: linked,
    // password and sessions kept, nothing wiped.
    const migrated = await mkAccount("migrated.staff@example.invalid", { passwordHash: h });
    await mkMember(A, migrated.id, "ADMIN");
    const migratedLive = await ls.createLoginSession({ accountId: migrated.id, membershipId: null, amr: ["pwd"] });
    // Block 8 (Sentinel should-fix): a verification code/link live before the Google link dies with it.
    assert.equal((await ev.issueEmailVerification(migrated.id, { ticket: "migrated-ticket" })).ok, true);
    const migMail = mail.filter((m): m is Extract<Mail, { kind: "verify_email" }> => m.kind === "verify_email" && m.to === "migrated.staff@example.invalid").at(-1)!;
    secrets.push(migMail.code, migMail.linkPath);
    assert.equal(await db.accountToken.count({ where: { accountId: migrated.id, kind: "VERIFY_EMAIL", usedAt: null, revokedAt: null } }), 1, "one live row before the link");
    const mg = await g.resolveGoogleAccount({ ...claims!, sub: "google-sub-6", email: "migrated.staff@example.invalid" });
    assert.equal(mg.ok && mg.outcome, "linked");
    const migratedAfter = await db.account.findUniqueOrThrow({ where: { id: migrated.id } });
    assert.equal(migratedAfter.passwordHash, h, "migrated staff keep their password");
    assert.ok(migratedAfter.emailVerifiedAt, "verified by migration");
    assert.equal(migratedAfter.sessionVersion, migrated.sessionVersion + 1, "Google link still bumps sv");
    assert.equal((await db.loginSession.findUniqueOrThrow({ where: { id: migratedLive.id } })).revokedAt, null, "rows not mass-revoked (sv bump ends them)");
    assert.equal(await db.accountToken.count({ where: { accountId: migrated.id, kind: "VERIFY_EMAIL", usedAt: null, revokedAt: null } }), 0, "no live VERIFY_EMAIL row after the migrated-staff link");
    assert.equal((await ev.verifyEmailCode(migrated.id, migMail.code, "migrated-ticket", new Date(), {})).ok, false, "the old code no longer works");
    assert.equal((await db.account.findUniqueOrThrow({ where: { id: migrated.id } })).passwordHash, h, "and the kept password is intact");
    await db.accountIdentity.deleteMany({ where: { subject: "google-sub-6" } });
    // Step 5: a sub already linked elsewhere wins over the email.
    assert.deepEqual(await g.resolveGoogleAccount({ ...claims!, sub: "google-sub-4", email: "g.user@example.invalid" }), { ok: true, accountId: before4.id, outcome: "signed_in" }, "sub wins; no merge");
    assert.equal(await db.accountIdentity.count(), 3);
    // Roles/memberships untouched by linking.
    assert.equal(await db.user.count({ where: { accountId: before4.id } }), 0);

    // No secret in any log line.
    assert.ok(secrets.length > 20);
    assert.ok(logged.every((line) => secrets.every((s) => !line.includes(s))), "no code, link, secret or recovery code logged");
    setAccountMailerForTests(null);
    process.stdout.write("accounts core passed: passwords (10+, common, 72 bytes); TOTP RFC 6238 vectors, +/-1 step, replay and parallel reuse refused, AES-GCM at rest; recovery codes single use; email verification HMAC codes, 5 tries per row even in parallel, resend limits, link path, ticket rule clears a squatter's password; 2FA enrol/confirm/login/disable with sv bumps; login sessions and log out everywhere; membership choice and 2FA requirement; Google OIDC (PKCE, signature/iss/aud/exp/nonce) with resolution steps 1-5 against a mocked IdP; nothing secret logged\n");
  } finally {
    await db.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
