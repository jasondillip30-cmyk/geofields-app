// Scout F-LR1 (launch-integrated): a mail failure must not break 2FA enrolment, recovery-code sign-in, regenerate or disable.
// afterChange used to await the security-notice send with no guard, so an unconfigured or down mailer returned 500 after the
// change was already saved: enroll ended every session and hid the recovery codes, and a recovery-code sign-in burned the
// code with no session. The notice now goes out quietly after the response. Local disposable Postgres only (test-mc-*); nothing is sent.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { NextRequest, type NextResponse } from "next/server";

import { POST as confirmRoute } from "../src/app/api/account/2fa/confirm/route";
import { POST as disableRoute } from "../src/app/api/account/2fa/disable/route";
import { POST as enrollRoute } from "../src/app/api/account/2fa/enroll/route";
import { POST as regenerateRoute } from "../src/app/api/account/2fa/recovery-codes/route";
import { POST as secondFactor } from "../src/app/api/auth/2fa/route";
import { POST as login } from "../src/app/api/auth/login/route";
import { GET as getSession } from "../src/app/api/auth/session/route";
import { settleAfterResponseForTests } from "../src/lib/after-response";
import { totpCode } from "../src/lib/auth/accounts/totp";
import { setAccountMailerForTests, unconfiguredResendMailer, type AccountMail, type AccountMailer } from "../src/lib/auth/accounts/mailer";
import { verifySessionToken } from "../src/lib/auth/session";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { testSessionToken } from "./lib/mc-session";

const SECRET = "PROVIDER_SECRET_detail_2fa1";
const PW = "tfa-mail-failure-pass-1";
const logs: string[] = [];
for (const level of ["log", "info", "warn", "error", "debug"] as const) {
  console[level] = (...args: unknown[]) => { logs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" ")); };
}

async function main() {
  process.exitCode = 1;
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");

  const afterChange = readFileSync("src/lib/auth/accounts/two-factor.ts", "utf8");
  assert.match(afterChange, /runAfterResponse\([\s\S]*sendAccountMailQuietly\(\{ kind: "security_notice"/);
  assert.doesNotMatch(afterChange, /getAccountMailer\(\)\.send\(\{ kind: "security_notice"/);

  const base = new PrismaClient();
  try {
    const req = (path: string, cookie: string | null, body?: unknown) => new NextRequest("http://localhost" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { ...(cookie ? { cookie: "gf_session=" + cookie } : {}), "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const json = async (res: Response | Promise<Response>) => {
      const r = await res;
      return { status: r.status, body: await r.json() as Record<string, unknown>, cookie: (r as NextResponse).cookies?.get("gf_session")?.value };
    };

    const throwing: AccountMailer = { async send(m: AccountMail) { throw new Error(`${SECRET} for ${m.to}`); } };
    let n = 0;
    for (const [label, mailer] of [["provider throws", throwing], ["production mail unconfigured", unconfiguredResendMailer]] as const) {
      // Fresh account per mailer so enroll starts from zero.
      const tag = `tfa-mail-${++n}@example.invalid`;
      const member = await base.user.create({
        data: { companyId: "cmp_geofields", email: tag, fullName: `Tfa Mail ${n}`, passwordHash: "legacy-not-a-login", role: "OFFICE" }
      });
      const before = await testSessionToken(member.id, { enrol: false });
      const id = (await verifySessionToken(before))!.accountId;
      await base.account.update({ where: { id }, data: { passwordHash: await hash(PW, 4), emailVerifiedAt: new Date() } });
      setAccountMailerForTests(mailer);
      logs.length = 0;

      // 1. Enroll: 200, 10 recovery codes, a fresh session. The enrolment is saved even though mail failed.
      const started = await json(enrollRoute(req("/api/account/2fa/enroll", before, {})));
      assert.equal(started.status, 200, `${label}: enroll starts`);
      const { ticket, secret } = started.body as { ticket: string; secret: string };
      const enrolled = await json(confirmRoute(req("/api/account/2fa/confirm", before, { ticket, code: totpCode(secret) })));
      assert.equal(enrolled.status, 200, `${label}: confirm succeeds (not 500)`);
      const codes = enrolled.body.recoveryCodes as string[];
      assert.equal(codes?.length, 10, `${label}: enroll returns the recovery codes`);
      assert.ok(enrolled.cookie, `${label}: enroll issues a session`);
      assert.equal((await json(getSession(req("/api/auth/session", enrolled.cookie!)))).status, 200, `${label}: the new session works`);
      assert.ok((await base.account.findUniqueOrThrow({ where: { id } })).totpEnrolledAt, `${label}: enrolment was saved`);

      // 2. Recovery-code sign-in: 200 and a session; the code is used exactly once.
      const step1 = await json(login(new Request("http://localhost/api/auth/login", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ email: tag, password: PW })
      })));
      assert.equal(step1.status, 200, `${label}: password step`);
      const viaRecovery = await json(secondFactor(new Request("http://localhost/api/auth/2fa", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ challenge: step1.body.challenge, code: codes[0] })
      })));
      assert.equal(viaRecovery.status, 200, `${label}: recovery-code sign-in succeeds (not 500)`);
      assert.ok(viaRecovery.cookie, `${label}: recovery-code sign-in issues a session`);
      assert.equal((await json(getSession(req("/api/auth/session", viaRecovery.cookie!)))).status, 200, `${label}: recovery session works`);
      assert.equal(await base.accountRecoveryCode.count({ where: { accountId: id, usedAt: { not: null } } }), 1, `${label}: the code was consumed`);
      assert.equal((await json(getSession(req("/api/auth/session", enrolled.cookie!)))).status, 401, `${label}: previous session ended`);

      // 3. Regenerate: 200 and 10 new codes, a fresh session.
      await base.account.update({ where: { id }, data: { totpLastStep: null } });
      const regen = await json(regenerateRoute(req("/api/account/2fa/recovery-codes", viaRecovery.cookie!, { code: totpCode(secret) })));
      assert.equal(regen.status, 200, `${label}: regenerate succeeds (not 500)`);
      assert.equal((regen.body.recoveryCodes as string[])?.length, 10, `${label}: regenerate returns the new recovery codes`);
      assert.ok(regen.cookie, `${label}: regenerate issues a session`);
      assert.equal((await json(getSession(req("/api/auth/session", regen.cookie!)))).status, 200);

      // 4. Disable (Office may turn it off): 200, authenticator cleared, a fresh session.
      await base.account.update({ where: { id }, data: { totpLastStep: null } });
      const off = await json(disableRoute(req("/api/account/2fa/disable", regen.cookie!, { code: totpCode(secret) })));
      assert.equal(off.status, 200, `${label}: disable succeeds (not 500)`);
      assert.equal((await base.account.findUniqueOrThrow({ where: { id } })).totpEnrolledAt, null, `${label}: authenticator was cleared`);
      assert.ok(off.cookie, `${label}: disable issues a session`);
      assert.equal((await json(getSession(req("/api/auth/session", off.cookie!)))).status, 200);

      await settleAfterResponseForTests();
      const joined = logs.join("\n");
      assert.ok(!joined.includes(SECRET) && !joined.includes(tag), `${label}: logs carry no provider detail or address`);
    }

    setAccountMailerForTests(null);
    process.exitCode = 0;
    process.stdout.write("2FA mail failure: enroll, recovery-code sign-in, regenerate and disable all succeed with a throwing or unconfigured mailer; recovery codes and sessions are returned; the code is not burned without a session.\n");
  } finally {
    setAccountMailerForTests(null);
    await settleAfterResponseForTests();
    await base.$disconnect();
  }
}

main().catch((error) => { process.stderr.write(String((error as Error)?.stack || error) + "\n"); process.exitCode = 1; });
