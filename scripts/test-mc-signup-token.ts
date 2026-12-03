// Wave 1 (R2): /signup needs a valid, live invite or join token. The check only looks (nothing is used up); a missing,
// invalid, expired, revoked, used-up or wrong-address token gets a clear 400 and creates no account and sends no mail;
// the token is never in a cookie, a response, a mail, a URL or a log line. Local disposable Postgres only.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { PrismaClient } from "@prisma/client";

import { POST as signup } from "../src/app/api/auth/signup/route";
import { acceptJoinLink } from "../src/lib/auth/accounts/joining";
import { setAccountMailerForTests, type AccountMail } from "../src/lib/auth/accounts/mailer";
import { SIGNUP_INVITE_READY_MESSAGE, SIGNUP_TOKEN_EMAIL_MESSAGE, SIGNUP_TOKEN_INVALID_MESSAGE, SIGNUP_TOKEN_REQUIRED_MESSAGE } from "../src/lib/auth/signup-messages";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const sha = (v: string) => createHash("sha256").update(v).digest("hex");

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  const mail: AccountMail[] = [];
  setAccountMailerForTests({ async send(m) { mail.push(m); } });
  const logs: string[] = [];
  const realLog = { log: console.log, info: console.info, warn: console.warn, error: console.error };
  let ip = 0;
  const call = async (body: Record<string, unknown>) => {
    const res = await signup(new Request("http://localhost/api/auth/signup", {
      method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `198.51.100.${++ip % 250}` }, body: JSON.stringify(body)
    }));
    return { status: res.status, body: (await res.json()) as Record<string, unknown>, setCookie: res.headers.get("set-cookie") || "" };
  };
  const person = (email: string) => ({ firstName: "Tok", surname: "Test", email, password: "a long enough pass" });
  const future = new Date(Date.now() + 86_400_000);
  const past = new Date(Date.now() - 1000);
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const admin = await fx.member(COMPANY_A, "tokadmin", "ADMIN");
    const base0 = await base.account.count(); // the Admin's own account
    const noAccountYet = async () => { assert.equal(await base.account.count(), base0, "no account created"); assert.equal(mail.length, 0, "nothing sent"); };
    const mkJoin = async (extra: Record<string, unknown> = {}) => {
      const token = randomBytes(32).toString("base64url");
      const row = await base.joinLink.create({ data: { companyId: COMPANY_A, tokenHash: sha(token), role: "FIELD", requiresApproval: true, expiresAt: future, createdById: admin.id, ...extra } });
      return { token, row };
    };
    const mkInvite = async (email: string, extra: Record<string, unknown> = {}) => {
      const token = randomBytes(32).toString("base64url");
      const row = await base.userInvite.create({ data: { companyId: COMPANY_A, email, role: "FIELD", tokenHash: sha(token), expiresAt: future, createdById: admin.id, ...extra } });
      return { token, row };
    };

    // Capture anything written to the console while the route runs (the token must not appear).
    console.log = console.info = console.warn = console.error = (...args: unknown[]) => { logs.push(args.map(String).join(" ")); };

    // 1. No token / bad token: a clear 400, nothing created, nothing mailed.
    const missing = await call(person("miss@example.invalid"));
    assert.deepEqual(missing, { status: 400, body: { message: SIGNUP_TOKEN_REQUIRED_MESSAGE, code: "SIGNUP_TOKEN_REQUIRED" }, setCookie: "" });
    for (const empty of [{ token: "" }, { token: null }, { kind: "join" }]) assert.equal((await call({ ...person("miss@example.invalid"), ...empty })).body.code, "SIGNUP_TOKEN_REQUIRED");
    const join = await mkJoin();
    for (const [body, label] of [
      [{ kind: "join", token: "short" }, "wrong shape"],
      [{ kind: "join", token: randomBytes(32).toString("base64url") }, "unknown token"],
      [{ kind: "invite", token: join.token }, "a join token offered as an invite"],
      [{ kind: "other", token: join.token }, "unknown kind"],
      [{ token: join.token }, "no kind"],
      [{ kind: "join", token: 12345 }, "not a string"],
      [{ kind: "join", token: { $ne: "" } }, "an object"]
    ] as const) {
      const r = await call({ ...person("bad@example.invalid"), ...body });
      assert.deepEqual([r.status, r.body.code, r.body.message, r.setCookie], [400, "SIGNUP_TOKEN_INVALID", SIGNUP_TOKEN_INVALID_MESSAGE, ""], label);
    }
    await noAccountYet();

    // 2. Not live: expired, revoked, used up (join link); expired, revoked, accepted (invite); company not ACTIVE.
    const dead: Array<[string, { token: string }, "join" | "invite"]> = [
      ["expired join link", await mkJoin({ expiresAt: past }), "join"],
      ["revoked join link", await mkJoin({ revokedAt: new Date() }), "join"],
      ["join link at maxUses", await mkJoin({ maxUses: 2, useCount: 2 }), "join"],
      ["expired invite", await mkInvite("dead@example.invalid", { expiresAt: past }), "invite"],
      ["revoked invite", await mkInvite("dead@example.invalid", { revokedAt: new Date() }), "invite"],
      ["accepted invite", await mkInvite("dead@example.invalid", { acceptedAt: new Date() }), "invite"]
    ];
    for (const [label, t, kind] of dead) {
      const r = await call({ ...person("dead@example.invalid"), kind, token: t.token });
      assert.deepEqual([r.status, r.body.code, r.setCookie], [400, "SIGNUP_TOKEN_INVALID", ""], label);
    }
    await base.$executeRawUnsafe(`UPDATE "Company" SET status = 'SUSPENDED' WHERE id = $1`, COMPANY_A);
    try {
      const suspended = await call({ ...person("susp@example.invalid"), kind: "join", token: join.token });
      assert.deepEqual([suspended.status, suspended.body.code], [400, "SIGNUP_TOKEN_INVALID"], "a company that is not ACTIVE gives no sign-up");
    } finally {
      await base.$executeRawUnsafe(`UPDATE "Company" SET status = 'ACTIVE' WHERE id = $1`, COMPANY_A);
    }
    await noAccountYet();

    // 3. An invite is for one address: another address is refused (nothing created); the right one (any case) signs up.
    const invite = await mkInvite("invited@example.invalid");
    const wrong = await call({ ...person("someone-else@example.invalid"), kind: "invite", token: invite.token });
    assert.deepEqual([wrong.status, wrong.body.code, wrong.body.message, wrong.setCookie], [400, "SIGNUP_TOKEN_EMAIL", SIGNUP_TOKEN_EMAIL_MESSAGE, ""]);
    assert.ok(!JSON.stringify(wrong.body).includes("invited@"), "the invited address is not revealed");
    await noAccountYet();
    const okInvite = await call({ ...person(" Invited@Example.invalid "), kind: "invite", token: invite.token });
    // Wave 1 (section 9): the invite proves the address, so the account is created verified and nothing is mailed.
    assert.equal(okInvite.status, 201);
    assert.equal(okInvite.body.message, SIGNUP_INVITE_READY_MESSAGE);
    assert.equal(mail.length, 0, "an invite signup sends no mail");

    // 4. A valid join token signs up and is NOT used up: useCount stays 0, still live for the next person, and still accepts.
    const j2 = await mkJoin({ maxUses: 1 });
    const okJoin = await call({ ...person("joiner1@example.invalid"), kind: "join", token: j2.token });
    assert.equal(okJoin.status, 202);
    assert.equal((await base.joinLink.findUniqueOrThrow({ where: { id: j2.row.id } })).useCount, 0, "the check did not count a use");
    assert.equal((await call({ ...person("joiner2@example.invalid"), kind: "join", token: j2.token })).status, 202, "still live for the next person");
    assert.equal((await base.userInvite.findUniqueOrThrow({ where: { id: invite.row.id } })).acceptedAt, null, "the invite was not accepted by signing up");
    const joiner = await base.account.findUniqueOrThrow({ where: { email: "joiner1@example.invalid" } });
    await base.account.update({ where: { id: joiner.id }, data: { emailVerifiedAt: new Date() } });
    const accepted = await acceptJoinLink(joiner.id, j2.token);
    assert.equal(accepted.ok, true, "the same token still accepts afterwards");
    assert.equal((await base.joinLink.findUniqueOrThrow({ where: { id: j2.row.id } })).useCount, 1, "only the accept counted a use");

    // 5. The token never shows up in a cookie, a response, a mail or a log line.
    for (const secret of [join.token, invite.token, j2.token]) {
      assert.ok(!okInvite.setCookie.includes(secret) && !okJoin.setCookie.includes(secret));
      assert.ok(!JSON.stringify([okInvite.body, okJoin.body, wrong.body, missing.body]).includes(secret));
      assert.ok(!JSON.stringify(mail).includes(secret), "not in any mail");
      assert.ok(!logs.join("\n").includes(secret), "not in any log line");
    }
    console.log = realLog.log; console.info = realLog.info; console.warn = realLog.warn; console.error = realLog.error;

    // 6. Source: the token travels in the POST body only; the pages pass it through the tab's sessionStorage, not the URL.
    const route = readFileSync("src/app/api/auth/signup/route.ts", "utf8");
    assert.match(route, /checkSignupToken\(\{ kind: body\?\.kind, token: body\?\.token \}/);
    assert.ok(route.indexOf("await checkSignupToken(") < route.indexOf("await registerAccount("), "the check runs before anything is created");
    const joiningSrc = readFileSync("src/lib/auth/accounts/joining.ts", "utf8");
    assert.doesNotMatch(route + joiningSrc.slice(joiningSrc.indexOf("export async function checkSignupToken")), /console\.|receiptTraceLog|logger/);
    const page = readFileSync("src/app/signup/page.tsx", "utf8");
    assert.match(page, /pendingSignupToken\(\)/);
    assert.match(page, /JSON\.stringify\(\{ \.\.\.form, kind: link\.kind, token: link\.token \}\)/);
    assert.doesNotMatch(page, /[?&#]token=|searchParams|location\.(search|hash)|router\.(push|replace)\([^)]*token/, "no token in a URL");
    assert.match(page, /signup-needs-link/, "without a token the page says so instead of showing the form");
    const card = readFileSync("src/app/invite/join-shared.tsx", "utf8");
    assert.match(card, /href="\/signup"/, "the invite and join pages link to /signup");
    assert.match(card, /this invite link is for/, "invite wording matches copy-links, not 'was sent to'");
    assert.match(card, /Request submitted/, "join approval is 'submitted', not 'sent'");
    assert.doesNotMatch(card, /Request sent/);
    assert.doesNotMatch(card, /the invite was sent to|the link you were sent|enter your code/);
    assert.doesNotMatch(SIGNUP_TOKEN_REQUIRED_MESSAGE, /sent/);
    assert.doesNotMatch(SIGNUP_TOKEN_EMAIL_MESSAGE, /sent/);
    assert.match(SIGNUP_TOKEN_REQUIRED_MESSAGE, /link you were given/);
    assert.match(SIGNUP_TOKEN_EMAIL_MESSAGE, /invite link is for/);
    assert.doesNotMatch(card, /href=\{?[`"]\/signup[?#]/, "without the token in the link");
    assert.match(readFileSync("src/lib/auth/token-links.ts", "utf8"), /export function pendingSignupToken/);
  } finally {
    console.log = realLog.log; console.info = realLog.info; console.warn = realLog.warn; console.error = realLog.error;
    await base.$disconnect();
  }
  console.log("signup token passed: missing, malformed, unknown, expired, revoked, used-up and wrong-address tokens give a clear 400 with no account and no mail; a live invite or join link signs up without being used up; the token stays out of cookies, responses, mail, logs and URLs");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
