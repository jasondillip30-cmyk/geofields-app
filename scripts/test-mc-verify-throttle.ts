// Verification throttles (spec 3.1; DROPPABLE-THROTTLE): code attempts `vc:` 5 per account (or typed address with no
// account, answered alike) across code rows and `vi:` 20 per client IP per 15 minutes; the link path counts `vi:`;
// the re-send shares the `s:` send cap with signup (5 per address per hour, same 202). 429 "Too many attempts. Try
// again later." Local disposable Postgres only (see scripts/lib/mc-test-db.ts).
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import type { NextResponse } from "next/server";

import { settleAfterResponseForTests } from "../src/lib/after-response";
import { POST as signup } from "../src/app/api/auth/signup/route";
import { POST as verifyCode } from "../src/app/api/auth/verify-email/route";
import { POST as verifyLink } from "../src/app/api/auth/verify-email/link/route";
import { POST as resend } from "../src/app/api/auth/verify-email/resend/route";
import { VERIFY_FAILURE_MESSAGE } from "../src/lib/auth/accounts/email-verification";
import { setAccountMailerForTests, type AccountMail } from "../src/lib/auth/accounts/mailer";
import { LOGIN_THROTTLED_MESSAGE, VERIFY_THROTTLE } from "../src/lib/db/login-throttle";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { signupToken } from "./lib/signup-token-fixture";

async function main() {
  assertMcTestDatabaseUrl();
  assert.deepEqual([VERIFY_THROTTLE.maxPerAccount, VERIFY_THROTTLE.maxPerIp], [5, 20]);
  assert.equal(LOGIN_THROTTLED_MESSAGE, "Too many attempts. Try again later.");
  const base = new PrismaClient();
  const mail: AccountMail[] = [];
  setAccountMailerForTests({ async send(m) { mail.push(m); } });
  let n = 0;
  let tok: Record<string, string> = {}; // Wave 1 (R2): a live join token for the signups
  const post = async (handler: (r: Request) => Promise<Response>, path: string, body: unknown, ip: string = `203.0.113.${++n % 250}`, cookie = "") => {
    const res = await handler(new Request("http://localhost" + path, {
      method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": ip, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body)
    }));
    const out = { status: res.status, body: (await res.json()) as Record<string, unknown>, res: res as NextResponse };
    await settleAfterResponseForTests();
    return out;
  };
  const codeFor = (to: string) => mail.filter((m): m is Extract<AccountMail, { kind: "verify_email" }> => m.kind === "verify_email" && m.to === to).at(-1)!.code;
  const wrong = (c: string) => (c === "000000" ? "111111" : "000000");
  const backdate = (email: string) => base.accountToken.updateMany({ where: { email }, data: { sentAt: new Date(Date.now() - 2 * 60_000) } });
  const locked = { status: 429, message: LOGIN_THROTTLED_MESSAGE };
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    tok = await signupToken(base);

    // 1. vc: 5 code attempts per account across IPs and code rows; then even the right code is refused.
    const s1 = await post(signup, "/api/auth/signup", { firstName: "A", surname: "B", email: "vc@example.invalid", password: "a long enough pass", ...tok });
    const ticket = "gf_signup=" + s1.res.cookies.get("gf_signup")!.value;
    for (let i = 0; i < 3; i++) assert.equal((await post(verifyCode, "/api/auth/verify-email", { email: "vc@example.invalid", code: wrong(codeFor("vc@example.invalid")) }, undefined, ticket)).status, 400);
    await backdate("vc@example.invalid");
    await post(resend, "/api/auth/verify-email/resend", { email: "vc@example.invalid" }, undefined, ticket); // new row, fresh 5 per row
    for (let i = 0; i < 2; i++) assert.equal((await post(verifyCode, "/api/auth/verify-email", { email: "vc@example.invalid", code: wrong(codeFor("vc@example.invalid")) }, undefined, ticket)).status, 400);
    const r1 = await post(verifyCode, "/api/auth/verify-email", { email: "VC@example.invalid", code: codeFor("vc@example.invalid") }, undefined, ticket);
    assert.deepEqual({ status: r1.status, message: r1.body.message }, locked, "6th attempt across rows: locked, even the right code");
    assert.equal((await base.account.findUniqueOrThrow({ where: { email: "vc@example.invalid" } })).emailVerifiedAt, null);
    // Unknown address: the same 400s, then the same 429.
    for (let i = 0; i < 5; i++) {
      const r = await post(verifyCode, "/api/auth/verify-email", { email: "ghost@example.invalid", code: "123456" });
      assert.deepEqual({ status: r.status, message: r.body.message }, { status: 400, message: VERIFY_FAILURE_MESSAGE });
    }
    const g = await post(verifyCode, "/api/auth/verify-email", { email: "ghost@example.invalid", code: "123456" });
    assert.deepEqual({ status: g.status, message: g.body.message }, locked, "no account: same lock");

    // 2. A right code clears the account key: 4 misses, success, then the count starts again.
    await post(signup, "/api/auth/signup", { firstName: "A", surname: "B", email: "clear@example.invalid", password: "a long enough pass", ...tok });
    for (let i = 0; i < 4; i++) await post(verifyCode, "/api/auth/verify-email", { email: "clear@example.invalid", code: wrong(codeFor("clear@example.invalid")) });
    assert.equal((await post(verifyCode, "/api/auth/verify-email", { email: "clear@example.invalid", code: codeFor("clear@example.invalid") })).status, 200);
    assert.equal(await base.loginThrottle.count({ where: { keyHash: { startsWith: "vc:" }, failures: { gte: 4 } } }), 2, "vc and ghost stay, clear@ key gone");

    // 3. vi: 20 code attempts per IP across addresses; the link path counts on the same IP key.
    const ip = "198.51.100.77";
    for (let i = 0; i < 15; i++) assert.equal((await post(verifyCode, "/api/auth/verify-email", { email: `x${i}@example.invalid`, code: "123456" }, ip)).status, 400);
    for (let i = 0; i < 5; i++) assert.equal((await post(verifyLink, "/api/auth/verify-email/link", { token: "A".repeat(43) }, ip)).status, 400);
    const v = await post(verifyCode, "/api/auth/verify-email", { email: "fresh@example.invalid", code: "123456" }, ip);
    assert.deepEqual({ status: v.status, message: v.body.message }, locked, "21st from the address");
    const l = await post(verifyLink, "/api/auth/verify-email/link", { token: "A".repeat(43) }, ip);
    assert.deepEqual({ status: l.status, message: l.body.message }, locked, "link path from the locked address");
    assert.equal((await post(verifyCode, "/api/auth/verify-email", { email: "fresh@example.invalid", code: "123456" }, "198.51.100.78")).status, 400, "another address unaffected");

    // 4. Re-send shares the s: cap with signup: 1 signup + 4 re-sends mail, the rest answer 202 and send nothing.
    await post(signup, "/api/auth/signup", { firstName: "A", surname: "B", email: "cap@example.invalid", password: "a long enough pass", ...tok });
    for (let i = 0; i < 6; i++) {
      await backdate("cap@example.invalid");
      assert.equal((await post(resend, "/api/auth/verify-email/resend", { email: "cap@example.invalid" })).status, 202);
    }
    assert.equal(mail.filter((m) => m.to === "cap@example.invalid").length, 5, "5 sends per address per hour");

    console.log("verify throttle passed: vc 5 per account across code rows (right code then refused; unknown address locked alike; success clears), vi 20 per IP across code and link; re-send shares the s: cap with signup (same 202)");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
