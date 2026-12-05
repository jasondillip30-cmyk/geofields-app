// Sentinel N6 and N1 (widened to every API write by security audit Batch B #3). (1) Origin check: state-changing requests to the member (remove, deny, approve, leave),
// join-link, invite (send, revoke, accept), join accept, employee and password-reset routes are refused with 403
// when the browser says they are cross-site (Sec-Fetch-Site cross-site / same-site, or an Origin of another host,
// or Origin "null"); same-origin and header-less (non-browser) requests pass; reads are not affected.
// (2) Cross-company: an Admin of company A naming a company-B membership, pending request, join link or invite
// gets 404 on every one of those routes, and the B rows are untouched. Local disposable Postgres only.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";

import { DELETE as deleteEmployee, PUT as putEmployee } from "../src/app/api/employees/[employeeId]/route";
import { DELETE as revokeInvite } from "../src/app/api/invites/route";
import { DELETE as revokeLink } from "../src/app/api/join-links/[linkId]/route";
import { POST as approve } from "../src/app/api/members/[membershipId]/approve/route";
import { POST as deny } from "../src/app/api/members/[membershipId]/deny/route";
import { POST as remove } from "../src/app/api/members/[membershipId]/remove/route";
import { CROSS_SITE_MESSAGE } from "../src/lib/auth/origin-check";
import { middleware } from "../src/middleware";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const ROUTES: Array<[string, string]> = [
  ["POST", "/api/members/m1/remove"], ["POST", "/api/members/m1/deny"], ["POST", "/api/members/m1/approve"], ["POST", "/api/members/m1/reset-link"], ["POST", "/api/members/m1/verify-email"], ["POST", "/api/members/leave"],
  ["POST", "/api/join-links"], ["DELETE", "/api/join-links/l1"], ["POST", "/api/invites"], ["DELETE", "/api/invites"],
  ["POST", "/api/invites/accept"], ["POST", "/api/join/accept"], ["DELETE", "/api/employees/e1"], ["PUT", "/api/employees/e1"], ["POST", "/api/employees"],
  ["POST", "/api/auth/password-reset/request"], ["POST", "/api/auth/password-reset/confirm"],
  // Batch B #3 (security-checklist audit): every API write, not only the membership routes.
  ["POST", "/api/auth/login"], ["POST", "/api/auth/logout"], ["POST", "/api/auth/signup"], ["POST", "/api/account/switch"],
  ["POST", "/api/clients"], ["POST", "/api/expenses"], ["PATCH", "/api/expenses/x1/status"], ["POST", "/api/inventory/movements"],
  ["PUT", "/api/admin/settings"], ["DELETE", "/api/projects/p1"], ["POST", "/API/clients"],
  // Post-launch item 3: create a company, the setup wizard, Admin step-down.
  ["POST", "/api/companies"], ["POST", "/api/company-setup"], ["PATCH", "/api/company-setup/profile"], ["POST", "/api/members/step-down"]
];

async function mw(method: string, path: string, headers: Record<string, string>) {
  const res = await middleware(new NextRequest("https://app.example" + path, { method, headers: { host: "app.example", ...headers } }));
  return { status: res.status, body: res.status === 403 ? await res.json().catch(() => null) : null };
}

async function checkOrigin() {
  for (const [method, path] of ROUTES) {
    for (const headers of <Array<Record<string, string>>>[{ origin: "https://evil.example" }, { "sec-fetch-site": "cross-site" }, { "sec-fetch-site": "same-site", origin: "https://sub.app.example" }, { origin: "null" }]) {
      const r = await mw(method, path, headers);
      assert.equal(r.status, 403, `${method} ${path} ${JSON.stringify(headers)}`);
      assert.deepEqual(r.body, { message: CROSS_SITE_MESSAGE });
    }
    for (const headers of <Array<Record<string, string>>>[{ origin: "https://app.example", "sec-fetch-site": "same-origin" }, {}, { "x-forwarded-host": "app.example", origin: "https://app.example" }]) {
      assert.notEqual((await mw(method, path, headers)).status, 403, `${method} ${path} same-origin ${JSON.stringify(headers)}`);
    }
  }
  // Reads and non-API pages are not affected.
  assert.notEqual((await mw("GET", "/api/join-links", { origin: "https://evil.example", "sec-fetch-site": "cross-site" })).status, 403);
  assert.notEqual((await mw("HEAD", "/api/clients", { origin: "https://evil.example", "sec-fetch-site": "cross-site" })).status, 403);
  assert.notEqual((await mw("POST", "/login", { origin: "https://evil.example" })).status, 403);
}

async function main() {
  await checkOrigin();
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const B = await fx.company("cmp_mc_oc_b", "Bravo");
    const adminA = await fx.member(COMPANY_A, "admin-a", "ADMIN");
    const adminB = await fx.member(B, "admin-b", "ADMIN");
    const memberB = await fx.member(B, "member-b", "FIELD");
    const pendingB = await fx.member(B, "pending-b", "FIELD", { status: "PENDING", isActive: false });
    const sha = (t: string) => createHash("sha256").update(t).digest("hex");
    const linkB = await base.joinLink.create({ data: { companyId: B, tokenHash: sha(fx.newToken()), role: "FIELD", requiresApproval: true, expiresAt: new Date(Date.now() + 86_400_000), createdById: adminB.id } });
    const inviteB = await base.userInvite.create({ data: { companyId: B, email: "x@example.invalid", role: "FIELD", tokenHash: sha(fx.newToken()), expiresAt: new Date(Date.now() + 86_400_000), createdById: adminB.id } });
    const t = await fx.token(adminA.id);
    const snapshot = async () => JSON.stringify([
      await base.user.findMany({ where: { companyId: B }, orderBy: { id: "asc" }, select: { id: true, status: true, isActive: true, role: true, sessionVersion: true } }),
      await base.joinLink.findUnique({ where: { id: linkB.id }, select: { revokedAt: true } }),
      await base.userInvite.findUnique({ where: { id: inviteB.id }, select: { revokedAt: true } })
    ]);
    const before = await snapshot();

    type MemberHandler = (request: NextRequest, context: { params: Promise<{ membershipId: string }> }) => Promise<Response>;
    const member = (h: MemberHandler, id: string, p: string) => h(fx.req(`/api/members/${id}/${p}`, t, "POST", {}), fx.params({ membershipId: id }));
    const results: Record<string, number> = {
      remove: (await member(remove, memberB.id, "remove")).status,
      deny: (await member(deny, pendingB.id, "deny")).status,
      approve: (await member(approve, pendingB.id, "approve")).status,
      employeeDelete: (await deleteEmployee(fx.req(`/api/employees/${memberB.id}`, t, "DELETE"), fx.params({ employeeId: memberB.id }))).status,
      employeeDeletePending: (await deleteEmployee(fx.req(`/api/employees/${pendingB.id}`, t, "DELETE"), fx.params({ employeeId: pendingB.id }))).status,
      employeePut: (await putEmployee(fx.req(`/api/employees/${memberB.id}`, t, "PUT", { fullName: "Hijack", role: "ADMIN" }), fx.params({ employeeId: memberB.id }))).status,
      joinLinkRevoke: (await revokeLink(fx.req(`/api/join-links/${linkB.id}`, t, "DELETE"), fx.params({ linkId: linkB.id }))).status,
      inviteRevoke: (await revokeInvite(fx.req("/api/invites", t, "DELETE", { inviteId: inviteB.id }))).status
    };
    assert.deepEqual(results, { remove: 404, deny: 404, approve: 404, employeeDelete: 404, employeeDeletePending: 404, employeePut: 404, joinLinkRevoke: 404, inviteRevoke: 404 });
    assert.equal(await snapshot(), before, "company B rows untouched");
    console.log("origin + cross-company passed: cross-site API writes are 403; a company-B id from a company-A Admin is 404 on every route");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
