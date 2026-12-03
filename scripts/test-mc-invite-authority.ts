// Sentinel B2-01: invites and join links do not outlive their creator's authority. At accept time the creator must
// still be an ACTIVE, active member who may grant the invite's role (rule 2); a join link needs its creator to still
// be an ACTIVE, active Admin. Covers creators demoted and deactivated through the employees route, and removed
// (status REMOVED) memberships; a creator who keeps the authority still works. Local disposable Postgres only.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { PrismaClient, type UserRole } from "@prisma/client";
import { NextRequest } from "next/server";

import { PUT as updateEmployee } from "../src/app/api/employees/[employeeId]/route";
import { acceptInvite, acceptJoinLink } from "../src/lib/auth/accounts/joining";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { testSessionToken } from "./lib/mc-session";

const A = "cmp_geofields";
const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const base = new PrismaClient();
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const mkAccount = (email: string) => base.account.create({ data: { email, firstName: "Au", surname: email.split("@")[0], passwordHash: "x", emailVerifiedAt: new Date() } });
    const mkMember = async (key: string, role: UserRole) => {
      const account = await mkAccount(`${key}@example.invalid`);
      return base.user.create({ data: { companyId: A, email: `${key}@example.invalid`, fullName: `Au ${key}`, passwordHash: "account-login-only", role, accountId: account.id } });
    };
    const [boss, admin2, admin3, admin4, manager1, manager2, manager3] = await Promise.all([
      mkMember("boss", "ADMIN"), mkMember("admin2", "ADMIN"), mkMember("admin3", "ADMIN"), mkMember("admin4", "ADMIN"),
      mkMember("manager1", "MANAGER"), mkMember("manager2", "MANAGER"), mkMember("manager3", "MANAGER")
    ]);
    const tBoss = await testSessionToken(boss.id);
    const put = async (targetId: string, body: object) => {
      const target = await base.user.findUniqueOrThrow({ where: { id: targetId } });
      const res = await updateEmployee(new NextRequest(`http://localhost/api/employees/${targetId}`, {
        method: "PUT", headers: { cookie: "gf_session=" + tBoss, "content-type": "application/json" },
        body: JSON.stringify({ fullName: target.fullName, role: target.role, isActive: target.isActive, ...body })
      }), { params: Promise.resolve({ employeeId: targetId }) });
      assert.equal(res.status, 200, await res.clone().text());
    };
    const inviteFrom = async (creatorId: string, role: UserRole) => {
      const token = newToken();
      const email = `inv-${randomBytes(4).toString("hex")}@example.invalid`;
      await base.userInvite.create({ data: { companyId: A, email, role, tokenHash: sha256(token), expiresAt: new Date(Date.now() + 86_400_000), createdById: creatorId } });
      const account = await mkAccount(email);
      return () => acceptInvite(account.id, token);
    };
    const linkFrom = async (creatorId: string) => {
      const token = newToken();
      await base.joinLink.create({ data: { companyId: A, tokenHash: sha256(token), role: "FIELD", requiresApproval: false, expiresAt: new Date(Date.now() + 86_400_000), createdById: creatorId } });
      return async () => acceptJoinLink((await mkAccount(`jl-${randomBytes(4).toString("hex")}@example.invalid`)).id, token);
    };

    // Creators that keep their authority: invites and links still work.
    assert.equal((await (await inviteFrom(manager1.id, "FIELD"))()).ok, true, "Manager's FIELD invite");
    assert.equal((await (await inviteFrom(boss.id, "MANAGER"))()).ok, true, "Admin's MANAGER invite");
    assert.equal((await (await linkFrom(boss.id))()).ok, true, "Admin's join link");

    // Prepared while the creators had authority.
    const demotedAdminsManagerInvite = await inviteFrom(admin2.id, "MANAGER");
    const demotedAdminsLink = await linkFrom(admin2.id);
    const demotedManagersInvite = await inviteFrom(manager2.id, "OFFICE");
    const deactivatedManagersInvite = await inviteFrom(manager3.id, "FIELD");
    const deactivatedAdminsLink = await linkFrom(admin3.id);
    const removedAdminsInvite = await inviteFrom(admin4.id, "FIELD");
    const removedAdminsLink = await linkFrom(admin4.id);

    // Demoted (employees route): Admin -> Manager may no longer give MANAGER, nor own a join link; Manager -> Field gives nothing.
    await put(admin2.id, { role: "MANAGER" });
    await put(manager2.id, { role: "FIELD" });
    assert.deepEqual(await demotedAdminsManagerInvite(), { ok: false }, "demoted Admin's MANAGER invite");
    assert.deepEqual(await demotedAdminsLink(), { ok: false }, "demoted Admin's join link");
    assert.deepEqual(await demotedManagersInvite(), { ok: false }, "demoted Manager's invite");
    // Deactivated (employees route).
    await put(manager3.id, { isActive: false });
    await put(admin3.id, { isActive: false });
    assert.deepEqual(await deactivatedManagersInvite(), { ok: false }, "deactivated Manager's invite");
    assert.deepEqual(await deactivatedAdminsLink(), { ok: false }, "deactivated Admin's join link");
    // Removed membership (status REMOVED, the spec's removal state).
    await base.user.update({ where: { id: admin4.id }, data: { status: "REMOVED", isActive: false, removedAt: new Date() } });
    assert.deepEqual(await removedAdminsInvite(), { ok: false }, "removed Admin's invite");
    assert.deepEqual(await removedAdminsLink(), { ok: false }, "removed Admin's join link");

    // Nothing was consumed or joined by the refused accepts.
    assert.equal(await base.userInvite.count({ where: { createdById: { in: [admin2.id, manager2.id, manager3.id, admin4.id] }, acceptedAt: { not: null } } }), 0);
    assert.equal(await base.joinLink.aggregate({ where: { createdById: { in: [admin2.id, admin3.id, admin4.id] } }, _sum: { useCount: true } }).then((r) => r._sum.useCount ?? 0), 0);
    assert.equal(await base.user.count({ where: { OR: [{ inviteId: { not: null } }, { joinLinkId: { not: null } }] } }), 3, "only the three valid accepts joined");
    console.log("invite authority test passed: invites and join links stop working when the creator is demoted, deactivated or removed; creators with authority still work");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
