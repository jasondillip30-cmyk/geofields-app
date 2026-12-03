// Invite / join-link accept throttle (spec 3.1 `n:` keys; DROPPABLE-THROTTLE): 10 failed attempts per token and 100
// per client IP per 15 minutes; over the cap a 429 before the token is looked at, the same for valid and invalid
// tokens. Successful accepts are not counted (Sentinel S2 / Scout F3): 15 people join with one link from one address.
// Local disposable Postgres only.
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { NextRequest, type NextResponse } from "next/server";

import { POST as login } from "../src/app/api/auth/login/route";
import { POST as acceptInviteRoute } from "../src/app/api/invites/accept/route";
import { POST as joinRoute } from "../src/app/api/join/accept/route";
import { LOGIN_THROTTLED_MESSAGE } from "../src/lib/db/login-throttle";
import { createHash } from "node:crypto";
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

    // Sentinel S2 / Scout F3: successes do not count. 15 crew members join with one link from one site address.
    const admin = await base.user.findFirstOrThrow({ where: { companyId: "cmp_geofields", role: "ADMIN", isActive: true, status: "ACTIVE" }, select: { id: true } })
      .catch(async () => base.user.create({ data: { companyId: "cmp_geofields", email: "admin.thr@example.invalid", fullName: "Admin", passwordHash: "account-login-only", role: "ADMIN" }, select: { id: true } }));
    const crewToken = "k".repeat(43);
    const link = await base.joinLink.create({ data: { companyId: "cmp_geofields", tokenHash: createHash("sha256").update(crewToken).digest("hex"), role: "FIELD", requiresApproval: false, expiresAt: new Date(Date.now() + 86_400_000), createdById: admin.id } });
    for (let i = 0; i < 15; i++) {
      const email = `crew${i}@example.invalid`;
      await base.account.create({ data: { email, firstName: "Crew", surname: String(i), passwordHash: await hash(pw, 4), emailVerifiedAt: new Date() } });
      const res = await login(new Request("http://localhost/api/auth/login", {
        method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `198.18.3.${i + 1}` }, body: JSON.stringify({ email, password: pw })
      }));
      const crewCookie = (res as NextResponse).cookies.get("gf_session")!.value;
      const joined = await joinRoute(new NextRequest("http://localhost/api/join/accept", {
        method: "POST", headers: { cookie: "gf_session=" + crewCookie, "content-type": "application/json", "x-forwarded-for": "198.51.100.77" }, body: JSON.stringify({ token: crewToken })
      }));
      assert.equal(joined.status, 200, `crew member ${i + 1} joins`);
    }
    assert.equal(await base.user.count({ where: { joinLinkId: link.id, status: "PENDING" } }), 15, "Wave 1: all 15 land PENDING");
    // Failures on that token still count: once the link is revoked, 10 failed tries, then 429.
    await base.joinLink.update({ where: { id: link.id }, data: { revokedAt: new Date() } });
    for (let i = 0; i < 10; i++) assert.equal((await call(joinRoute, "/api/join/accept", crewToken, `203.0.113.${150 + i}`)).status, 400);
    assert.equal((await call(joinRoute, "/api/join/accept", crewToken, "203.0.113.200")).status, 429, "failures still capped at 10 per token");
    console.log("invite throttle test passed: n: keys cap failed accepts at 10 per token and 100 per IP; 429 before the token is read; 15 joins on one link all succeed");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
