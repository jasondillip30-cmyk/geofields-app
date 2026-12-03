// Invite / join-link accept throttle (spec 3.1 `n:` keys; DROPPABLE-THROTTLE): 10 attempts per token and 100 per
// client IP per 15 minutes; over the cap a 429 before the token is looked at, the same for valid and invalid tokens.
// Local disposable Postgres only.
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { NextRequest, type NextResponse } from "next/server";

import { POST as login } from "../src/app/api/auth/login/route";
import { POST as acceptInviteRoute } from "../src/app/api/invites/accept/route";
import { POST as joinRoute } from "../src/app/api/join/accept/route";
import { LOGIN_THROTTLED_MESSAGE } from "../src/lib/db/login-throttle";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";

async function main() {
  assertMcTestDatabaseUrl();
  const base = new PrismaClient();
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const pw = "pw-invite-throttle-1";
    await base.account.create({ data: { email: "t@example.invalid", firstName: "T", surname: "T", passwordHash: await hash(pw, 4), emailVerifiedAt: new Date() } });
    const signed = await login(new Request("http://localhost/api/auth/login", {
      method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": "198.18.1.1" }, body: JSON.stringify({ email: "t@example.invalid", password: pw })
    }));
    const cookie = (signed as NextResponse).cookies.get("gf_session")!.value;
    const call = async (route: typeof joinRoute, path: string, token: string, ip: string) => {
      const res = await route(new NextRequest("http://localhost" + path, {
        method: "POST", headers: { cookie: "gf_session=" + cookie, "content-type": "application/json", "x-forwarded-for": ip }, body: JSON.stringify({ token })
      }));
      return { status: res.status, body: (await res.json()) as { message?: string } };
    };

    // Per token: 10 tries from 10 addresses, the 11th is throttled (and so are the invite route's for that token).
    const tok = "a".repeat(43);
    for (let i = 0; i < 10; i++) assert.equal((await call(joinRoute, "/api/join/accept", tok, `203.0.113.${i + 1}`)).status, 400);
    const held = await call(joinRoute, "/api/join/accept", tok, "203.0.113.99");
    assert.equal(held.status, 429);
    assert.equal(held.body.message, LOGIN_THROTTLED_MESSAGE);
    assert.equal((await call(acceptInviteRoute, "/api/invites/accept", tok, "203.0.113.98")).status, 429, "shared n: key per token");

    // Per IP: 100 different tokens from one address (a crew on one site NAT, Sentinel B2-06), the 101st is throttled.
    for (let i = 0; i < 100; i++) assert.equal((await call(acceptInviteRoute, "/api/invites/accept", String(i).padStart(43, "b"), "198.51.100.50")).status, 400);
    assert.equal((await call(acceptInviteRoute, "/api/invites/accept", "c".repeat(43), "198.51.100.50")).status, 429);
    assert.equal((await call(acceptInviteRoute, "/api/invites/accept", "c".repeat(43), "198.51.100.51")).status, 400, "another address still gets an answer");
    console.log("invite throttle test passed: n: keys cap accepts at 10 per token and 100 per IP; 429 before the token is read");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
