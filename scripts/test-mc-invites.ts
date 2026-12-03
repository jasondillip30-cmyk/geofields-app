// Invites, join links and approval (spec 3.3 items 1-4, section 6 item 7; section 10 block 2). Email invites:
// same 202 for any address, hashed single-use token bound to the invited email, counts as email verification for
// it; expired, reused, revoked and wrong-email tokens give one message; rule 2 (Managers invite Office / Mechanic /
// Field only; STAFF only in company #1). Join links: Admin only; never Admin / Manager (route and DB CHECK); need a
// verified email (requireSignedInAccount verifiedEmail); PENDING by default; maxUses holds under 20 parallel uses;
// expiry and revocation; the same account twice is a no-op. Approval by an Admin / Manager within rule 2; the same
// account keeps independent memberships in two companies; other-company ids are 404. Mail on the stub interface.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";
import { NextRequest, type NextResponse } from "next/server";

import { POST as login } from "../src/app/api/auth/login/route";
import { GET as listInvites, POST as invite, DELETE as revokeInviteRoute } from "../src/app/api/invites/route";
import { POST as acceptInviteRoute } from "../src/app/api/invites/accept/route";
import { POST as joinRoute } from "../src/app/api/join/accept/route";
import { GET as listLinks, POST as createLink } from "../src/app/api/join-links/route";
import { DELETE as revokeLinkRoute } from "../src/app/api/join-links/[linkId]/route";
import { PUT as updateEmployee } from "../src/app/api/employees/[employeeId]/route";
import { GET as listMemberships } from "../src/app/api/account/memberships/route";
import { POST as approveRoute } from "../src/app/api/members/[membershipId]/approve/route";
import { setAccountMailerForTests, type AccountMail } from "../src/lib/auth/accounts/mailer";
import { INVITE_FAILURE_MESSAGE, JOIN_FAILURE_MESSAGE } from "../src/lib/auth/accounts/joining";
import { INVITE_SENT_MESSAGE } from "../src/lib/invites";
import { middleware } from "../src/middleware";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { testSessionToken } from "./lib/mc-session";

const A = "cmp_geofields";
const B = "cmp_mc_invites_b";
const PW = "pw-invites-test-1";
const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const base = new PrismaClient();
  const mail: AccountMail[] = [];
  setAccountMailerForTests({ async send(m) { mail.push(m); } });
  let ip = 0;
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    await base.$executeRawUnsafe(`INSERT INTO "Company" (id, name, code, status, "blobPrefix", "updatedAt") VALUES ($1, 'MC Invites B', 'mc-invites-b', 'ACTIVE', 'c/' || $1 || '/', now())`, B);
    const pwHash = await hash(PW, 4);
    const mkAccount = (email: string, verified = true) =>
      base.account.create({ data: { email, firstName: "Jo", surname: email.split("@")[0], passwordHash: pwHash, emailVerifiedAt: verified ? new Date() : null } });
    const mkMember = async (companyId: string, email: string, role: "ADMIN" | "MANAGER" | "OFFICE" | "FIELD") => {
      const account = await mkAccount(email);
      return base.user.create({ data: { companyId, email, fullName: `Member ${email}`, passwordHash: "legacy-not-a-login", role, accountId: account.id } });
    };
    const json = async (res: Response | Promise<Response>) => {
      const r = await res;
      return { status: r.status, body: (await r.json()) as Record<string, any>, cookie: (r as NextResponse).cookies?.get("gf_session")?.value }; // eslint-disable-line @typescript-eslint/no-explicit-any
    };
    const req = (path: string, token: string | null, method = "GET", body?: unknown) => new NextRequest("http://localhost" + path, {
      method, headers: { ...(token ? { cookie: "gf_session=" + token } : {}), "content-type": "application/json", "x-forwarded-for": `192.0.2.${++ip % 250}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const signIn = async (email: string) => {
      const r = await json(login(new Request("http://localhost/api/auth/login", {
        method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `198.18.0.${++ip % 250}` }, body: JSON.stringify({ email, password: PW })
      })));
      assert.equal(r.status, 200, `sign in ${email}`);
      return r.cookie!;
    };
    // The accept throttle (n: keys, DROPPABLE-THROTTLE) is tested in test-mc-invite-throttle.ts; reset it between steps.
    const clearThrottle = () => base.$executeRawUnsafe(`DO $$ BEGIN IF to_regclass('"LoginThrottle"') IS NOT NULL THEN DELETE FROM "LoginThrottle"; END IF; END $$`);
    const tokenFrom = (m: AccountMail | undefined, prefix: string) => {
      assert.ok(m && m.kind === "invite");
      assert.ok(m.linkPath.startsWith(prefix));
      return m.linkPath.slice(prefix.length);
    };

    const adminA = await mkMember(A, "admin.a@example.invalid", "ADMIN");
    const managerA = await mkMember(A, "manager.a@example.invalid", "MANAGER");
    const officeA = await mkMember(A, "office.a@example.invalid", "OFFICE");
    const adminB = await mkMember(B, "admin.b@example.invalid", "ADMIN");
    const [tAdminA, tManagerA, tOfficeA, tAdminB] = await Promise.all([testSessionToken(adminA.id), testSessionToken(managerA.id), testSessionToken(officeA.id), testSessionToken(adminB.id)]);
    mail.length = 0; // 2FA enrolment notices of the test Admins / Managers

    // 1. Invite creation: rule 2 and STAFF; one answer for unknown addresses and accounts of other companies.
    // Bore (block 4): a member of this company is refused up front (409, their Employees row; see test-mc-existing-member).
    assert.equal((await json(invite(req("/api/invites", tOfficeA, "POST", { email: "x@example.invalid", role: "FIELD" })))).status, 403, "office cannot invite");
    for (const role of ["MANAGER", "ADMIN"]) {
      assert.equal((await json(invite(req("/api/invites", tManagerA, "POST", { email: "x@example.invalid", role })))).status, 403, `manager invites ${role}`);
    }
    assert.equal((await json(invite(req("/api/invites", tAdminB, "POST", { email: "x@example.invalid", role: "STAFF" })))).status, 403, "STAFF only in company #1");
    assert.equal((await json(invite(req("/api/invites", tAdminA, "POST", { email: "nope", role: "FIELD" })))).status, 400);
    assert.equal((await json(invite(req("/api/invites", tAdminA, "POST", { email: "x@example.invalid", role: "BOSS" })))).status, 400);
    assert.equal(mail.length, 0);
    const newbie = await mkAccount("newbie@example.invalid", false); // unverified account: the invite link verifies it
    for (const [actor, email, role] of [[tManagerA, " NEWBIE@example.invalid ", "FIELD"], [tAdminA, "nobody@example.invalid", "MANAGER"], [tAdminA, adminB.email, "OFFICE"]] as const) {
      const r = await json(invite(req("/api/invites", actor, "POST", { email, role, companyId: B })));
      assert.equal(r.status, 202, email);
      // Same answer for any address (Wave 1: plus this invite's own link, which is the Admin's to copy; its shape is the same everywhere).
      assert.deepEqual(Object.keys(r.body).sort(), ["expiresAt", "linkPath", "message"]);
      assert.equal(r.body.message, INVITE_SENT_MESSAGE);
      assert.match(String(r.body.linkPath), /^\/invite#token=[A-Za-z0-9_-]{43}$/);
    }
    assert.equal(mail.length, 3);
    assert.equal((await json(invite(req("/api/invites", tAdminA, "POST", { email: officeA.email, role: "OFFICE" })))).status, 409, "already a member here");
    assert.equal(mail.length, 3);
    assert.equal(mail[0].to, "newbie@example.invalid");
    assert.ok(mail[0].kind === "invite" && mail[0].companyName && !JSON.stringify(mail[0]).includes("MC Invites B"), "mail names only this company");
    const newbieToken = tokenFrom(mail[0], "/invite#token=");
    const invRow = await base.userInvite.findFirstOrThrow({ where: { email: "newbie@example.invalid" } });
    assert.equal(invRow.companyId, A, "client companyId ignored (rule 1)");
    assert.equal(invRow.tokenHash, sha256(newbieToken));
    assert.ok(!JSON.stringify(await base.userInvite.findMany()).includes(newbieToken), "no raw token stored");
    assert.equal((await base.auditLog.count({ where: { companyId: A, action: "invite_created" } })), 3);
    const listed = await json(listInvites(req("/api/invites", tAdminA)));
    assert.equal(listed.status, 200);
    assert.equal(listed.body.data.length, 3);
    assert.ok(!JSON.stringify(listed.body).includes("tokenHash"));
    assert.equal((await json(listInvites(req("/api/invites", tAdminB)))).body.data.length, 0, "company B sees none of A's invites");

    // 2. Resend revokes the open one.
    await json(invite(req("/api/invites", tAdminA, "POST", { email: "nobody@example.invalid", role: "MANAGER" })));
    const nobodyRows = await base.userInvite.findMany({ where: { email: "nobody@example.invalid" }, orderBy: { createdAt: "asc" } });
    assert.equal(nobodyRows.length, 2);
    assert.ok(nobodyRows[0].revokedAt && !nobodyRows[1].revokedAt);
    const staleToken = tokenFrom(mail[1], "/invite#token=");

    // 3. Accept: middleware lets an account token reach the accept route; wrong email, revoked token, garbage: same message.
    const tNewbie = await signIn("newbie@example.invalid");
    const mw = await middleware(new NextRequest("http://localhost/api/invites/accept", { method: "POST", headers: { cookie: "gf_session=" + tNewbie } }));
    assert.notEqual(mw.status, 401, "accept route reachable with an account token");
    assert.equal((await json(acceptInviteRoute(req("/api/invites/accept", null, "POST", { token: newbieToken })))).status, 401);
    for (const token of [staleToken, "x".repeat(43), "short", 7]) {
      const r = await json(acceptInviteRoute(req("/api/invites/accept", tNewbie, "POST", { token })));
      assert.equal(r.status, 400);
      assert.deepEqual(r.body, { message: INVITE_FAILURE_MESSAGE });
    }
    const tOffice = await signIn(officeA.email);
    assert.deepEqual((await json(acceptInviteRoute(req("/api/invites/accept", tOffice, "POST", { token: newbieToken })))).body, { message: INVITE_FAILURE_MESSAGE }, "wrong email");
    // Wave 1 (Sentinel block 8 should-fix): a code live from before the accept must be dead after it.
    await base.accountToken.create({ data: { kind: "VERIFY_EMAIL", accountId: newbie.id, email: newbie.email, linkTokenHash: sha256("b8-live-verify-row"), codeHash: sha256("b8-code"), expiresAt: new Date(Date.now() + 600_000) } });
    assert.equal(await base.accountToken.count({ where: { accountId: newbie.id, kind: "VERIFY_EMAIL", usedAt: null, revokedAt: null } }), 1, "one live verification row before the accept");
    const ok = await json(acceptInviteRoute(req("/api/invites/accept", tNewbie, "POST", { token: newbieToken })));
    assert.equal(ok.status, 200);
    assert.equal(await base.accountToken.count({ where: { accountId: newbie.id, kind: "VERIFY_EMAIL", usedAt: null, revokedAt: null } }), 0, "accepting the invite revoked the live verification rows");
    assert.equal(ok.body.state, "active");
    const joined = await base.user.findUniqueOrThrow({ where: { id: ok.body.membershipId } });
    assert.deepEqual([joined.companyId, joined.role, joined.status, joined.accountId, joined.inviteId], [A, "FIELD", "ACTIVE", newbie.id, invRow.id]);
    assert.ok((await base.account.findUniqueOrThrow({ where: { id: newbie.id } })).emailVerifiedAt, "invite link verified the address");
    assert.ok((await base.userInvite.findUniqueOrThrow({ where: { id: invRow.id } })).acceptedAt);
    assert.ok(await base.accountEvent.findFirst({ where: { accountId: newbie.id, type: "membership_joined" } }));
    assert.ok(await base.auditLog.findFirst({ where: { companyId: A, action: "invite_accepted", entityId: invRow.id } }));
    assert.deepEqual((await json(acceptInviteRoute(req("/api/invites/accept", tNewbie, "POST", { token: newbieToken })))).body, { message: INVITE_FAILURE_MESSAGE }, "single use");

    // 4. Expired and revoked invites; revoke is scoped (B cannot revoke A's invite: 404).
    await json(invite(req("/api/invites", tAdminA, "POST", { email: "late@example.invalid", role: "FIELD" })));
    const lateToken = tokenFrom(mail.at(-1), "/invite#token=");
    await base.userInvite.update({ where: { tokenHash: sha256(lateToken) }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await mkAccount("late@example.invalid");
    const tLate = await signIn("late@example.invalid");
    assert.deepEqual((await json(acceptInviteRoute(req("/api/invites/accept", tLate, "POST", { token: lateToken })))).body, { message: INVITE_FAILURE_MESSAGE }, "expired");
    await json(invite(req("/api/invites", tAdminA, "POST", { email: "late@example.invalid", role: "FIELD" })));
    const late2 = tokenFrom(mail.at(-1), "/invite#token=");
    const late2Row = await base.userInvite.findUniqueOrThrow({ where: { tokenHash: sha256(late2) } });
    assert.equal((await json(revokeInviteRoute(req("/api/invites", tAdminB, "DELETE", { inviteId: late2Row.id })))).status, 404, "other company's invite");
    assert.equal((await json(revokeInviteRoute(req("/api/invites", tAdminA, "DELETE", { inviteId: late2Row.id })))).status, 200);
    assert.deepEqual((await json(acceptInviteRoute(req("/api/invites/accept", tLate, "POST", { token: late2 })))).body, { message: INVITE_FAILURE_MESSAGE }, "revoked");
    assert.equal(await base.user.count({ where: { email: "late@example.invalid" } }), 0);

    // 5. Join links: Admin only; never Admin / Manager (route + DB CHECK); bad options are 400.
    assert.equal((await json(createLink(req("/api/join-links", tManagerA, "POST", { role: "FIELD" })))).status, 403);
    assert.equal((await json(listLinks(req("/api/join-links", tManagerA)))).status, 403);
    for (const role of ["ADMIN", "MANAGER"]) assert.equal((await json(createLink(req("/api/join-links", tAdminA, "POST", { role })))).status, 400, `join link ${role}`);
    assert.equal((await json(createLink(req("/api/join-links", tAdminB, "POST", { role: "STAFF" })))).status, 400, "STAFF only in company #1");
    assert.equal((await json(createLink(req("/api/join-links", tAdminA, "POST", { role: "FIELD", expiresInDays: 15 })))).status, 400, "join links last 14 days at most (B2-09)");
    const longest = await json(createLink(req("/api/join-links", tAdminA, "POST", { role: "FIELD", expiresInDays: 14 })));
    assert.equal(longest.status, 201, "14 days is allowed");
    await base.joinLink.update({ where: { tokenHash: sha256(String(longest.body.data.path).replace("/join#token=", "")) }, data: { revokedAt: new Date() } });
    assert.equal((await json(createLink(req("/api/join-links", tAdminA, "POST", { role: "FIELD", maxUses: 0 })))).status, 400);
    await assert.rejects(base.$executeRawUnsafe(`INSERT INTO "JoinLink" (id, "companyId", "tokenHash", role, "expiresAt", "createdById") VALUES ('jl_bad', $1, 'h-bad', 'MANAGER', now() + interval '1 day', $2)`, A, adminA.id), /JoinLink_role_check/);
    const made = await json(createLink(req("/api/join-links", tAdminA, "POST", { role: "OFFICE", maxUses: 5, companyId: B })));
    assert.equal(made.status, 201);
    assert.equal(made.body.data.requiresApproval, true, "PENDING by default");
    const linkToken = String(made.body.data.path).replace("/join#token=", "");
    const linkRow = await base.joinLink.findUniqueOrThrow({ where: { tokenHash: sha256(linkToken) } });
    assert.equal(linkRow.companyId, A);
    assert.ok(!JSON.stringify((await json(listLinks(req("/api/join-links", tAdminA)))).body).includes(linkToken));

    // 6. Wave 1 (plan 9): an UNVERIFIED account may use a join link but is always PENDING (even on an approval-free link) and is NOT
    //    verified by it; a verified one on the same approval-free link is PENDING too.
    //    Wave 1 (Bore): the create API refuses a no-approval link, and a link that already carries requiresApproval=false (made before
    //    this rule, written directly) is forced to PENDING at use time for verified and unverified accounts alike.
    const refused = await json(createLink(req("/api/join-links", tAdminA, "POST", { role: "FIELD", requiresApproval: false })));
    assert.equal(refused.status, 400, "creating a no-approval link is refused");
    assert.match(String(refused.body.message), /always need approval/);
    const linksBefore = await base.joinLink.count({ where: { companyId: A } });
    for (const odd of [{ requiresApproval: "false" }, { requiresApproval: 0 }, { requiresApproval: null }]) {
      assert.equal((await json(createLink(req("/api/join-links", tAdminA, "POST", { role: "FIELD", ...odd })))).status, 400, "a non-boolean flag is still a 400");
    }
    assert.equal(await base.joinLink.count({ where: { companyId: A } }), linksBefore, "the refused calls created nothing");
    const explicit = await json(createLink(req("/api/join-links", tAdminA, "POST", { role: "FIELD", requiresApproval: true })));
    assert.equal(explicit.body.data.requiresApproval, true);
    const freeToken = randomBytes(32).toString("base64url");
    await base.joinLink.create({ data: { companyId: A, tokenHash: sha256(freeToken), role: "FIELD", requiresApproval: false, expiresAt: new Date(Date.now() + 86_400_000), createdById: adminA.id } });
    const unverifiedJoiner = await mkAccount("unverified.joiner@example.invalid", false);
    const tUnverified = await signIn("unverified.joiner@example.invalid");
    const unverifiedJoin = await json(joinRoute(req("/api/join/accept", tUnverified, "POST", { token: freeToken })));
    assert.deepEqual([unverifiedJoin.status, unverifiedJoin.body.state], [200, "pending"], "unverified: PENDING even on a no-approval link");
    const unverifiedMembership = await base.user.findFirstOrThrow({ where: { companyId: A, accountId: unverifiedJoiner.id } });
    assert.deepEqual([unverifiedMembership.status, unverifiedMembership.isActive], ["PENDING", false]);
    assert.equal((await base.account.findUniqueOrThrow({ where: { id: unverifiedJoiner.id } })).emailVerifiedAt, null, "a join link never verifies the email");
    const verifiedJoiner = await mkAccount("verified.freejoiner@example.invalid");
    const freeJoin = await json(joinRoute(req("/api/join/accept", await signIn(verifiedJoiner.email), "POST", { token: freeToken })));
    assert.deepEqual([freeJoin.status, freeJoin.body.state], [200, "pending"], "verified on a legacy no-approval link: PENDING too (Wave 1)");
    assert.deepEqual((await base.user.findFirstOrThrow({ where: { companyId: A, accountId: verifiedJoiner.id } })).status, "PENDING");
    assert.equal((await base.user.findFirstOrThrow({ where: { companyId: A, accountId: verifiedJoiner.id } })).isActive, false);

    // 7. maxUses under 20 parallel uses: exactly 5 PENDING memberships; the same account twice is a no-op.
    const joiners = await Promise.all(Array.from({ length: 20 }, (_, i) => mkAccount(`joiner${i}@example.invalid`)));
    const joinTokens = await Promise.all(joiners.map((j) => signIn(j.email)));
    const results = await Promise.all(joinTokens.map((t) => json(joinRoute(req("/api/join/accept", t, "POST", { token: linkToken })))));
    assert.equal(results.filter((r) => r.status === 200).length, 5);
    // 400 past maxUses; 429 when the per-token accept throttle (DROPPABLE-THROTTLE) answers first.
    assert.ok(results.filter((r) => r.status !== 200).every((r) => (r.status === 400 && r.body.message === JOIN_FAILURE_MESSAGE) || r.status === 429));
    await clearThrottle();
    assert.equal((await base.joinLink.findUniqueOrThrow({ where: { id: linkRow.id } })).useCount, 5);
    const pendingRows = await base.user.findMany({ where: { companyId: A, joinLinkId: linkRow.id } });
    assert.equal(pendingRows.length, 5);
    assert.ok(pendingRows.every((m) => m.status === "PENDING" && m.role === "OFFICE"));
    // Sentinel B2-02: PENDING members are inactive (out of every isActive picker) and cannot be edited back on.
    assert.ok(pendingRows.every((m) => m.isActive === false), "PENDING is created inactive");
    const editPending = await json(updateEmployee(req(`/api/employees/${pendingRows[1].id}`, tAdminA, "PUT", { fullName: "Edited", role: "OFFICE", isActive: true }), { params: Promise.resolve({ employeeId: pendingRows[1].id }) }));
    assert.equal(editPending.status, 409, "PUT refuses a PENDING membership");
    assert.deepEqual(await base.user.findUniqueOrThrow({ where: { id: pendingRows[1].id }, select: { status: true, isActive: true } }), { status: "PENDING", isActive: false });
    const pendingAccount = await base.account.findUniqueOrThrow({ where: { id: pendingRows[1].accountId! } });
    const pickers = await json(listMemberships(req("/api/account/memberships", await signIn(pendingAccount.email))));
    assert.equal(pickers.status, 200);
    const pendingEntry = pickers.body.memberships.find((m: { id: string }) => m.id === pendingRows[1].id);
    assert.equal(pendingEntry, undefined, "a PENDING membership is not in the person's own picker (block 3 item 3)");
    const winner = joinTokens[results.findIndex((r) => r.status === 200)];
    const again = await json(joinRoute(req("/api/join/accept", winner, "POST", { token: linkToken })));
    assert.equal(again.status, 200, "same account twice: no-op");
    assert.equal(again.body.state, "pending");
    assert.equal((await base.joinLink.findUniqueOrThrow({ where: { id: linkRow.id } })).useCount, 5, "no-op does not count a use");

    // 8. Approval: rule 2 on the final role; only PENDING; other company 404.
    const pend = pendingRows[0];
    assert.equal((await json(approveRoute(req(`/api/members/${pend.id}/approve`, tManagerA, "POST", { role: "MANAGER" }), { params: Promise.resolve({ membershipId: pend.id }) }))).status, 403);
    assert.equal((await json(approveRoute(req(`/api/members/${pend.id}/approve`, tAdminB, "POST", {}), { params: Promise.resolve({ membershipId: pend.id }) }))).status, 404);
    const approved = await json(approveRoute(req(`/api/members/${pend.id}/approve`, tManagerA, "POST", { role: "FIELD" }), { params: Promise.resolve({ membershipId: pend.id }) }));
    assert.equal(approved.status, 200);
    const after = await base.user.findUniqueOrThrow({ where: { id: pend.id } });
    assert.deepEqual([after.status, after.isActive, after.role, after.sessionVersion], ["ACTIVE", true, "FIELD", pend.sessionVersion + 1]);
    assert.equal((await json(approveRoute(req(`/api/members/${pend.id}/approve`, tAdminA, "POST", {}), { params: Promise.resolve({ membershipId: pend.id }) }))).status, 409);
    assert.ok(await base.auditLog.findFirst({ where: { companyId: A, action: "membership_approved", entityId: pend.id } }));

    // 9. Expiry and revocation of links; an approval-free link gives ACTIVE; two companies, two memberships.
    const open = await json(createLink(req("/api/join-links", tAdminB, "POST", { role: "FIELD" })));
    const openToken = String(open.body.data.path).replace("/join#token=", "");
    const both = joiners[0];
    const tBoth = joinTokens[0];
    const inB = await json(joinRoute(req("/api/join/accept", tBoth, "POST", { token: openToken })));
    assert.equal(inB.status, 200);
    assert.equal(inB.body.state, "pending", "Wave 1: a join link always lands PENDING");
    assert.equal(await base.user.count({ where: { accountId: both.id } }), (await base.user.count({ where: { accountId: both.id, companyId: A } })) + 1, "independent membership in B");
    assert.equal((await json(revokeLinkRoute(req("/x", tAdminA, "DELETE"), { params: Promise.resolve({ linkId: open.body.data.id }) }))).status, 404, "A cannot revoke B's link");
    assert.equal((await json(revokeLinkRoute(req("/x", tAdminB, "DELETE"), { params: Promise.resolve({ linkId: open.body.data.id }) }))).status, 200);
    assert.deepEqual((await json(joinRoute(req("/api/join/accept", joinTokens[1], "POST", { token: openToken })))).body, { message: JOIN_FAILURE_MESSAGE }, "revoked link");
    const exp = await json(createLink(req("/api/join-links", tAdminB, "POST", { role: "FIELD" })));
    await base.joinLink.update({ where: { id: exp.body.data.id }, data: { expiresAt: new Date(Date.now() - 1000) } });
    assert.deepEqual((await json(joinRoute(req("/api/join/accept", joinTokens[1], "POST", { token: String(exp.body.data.path).replace("/join#token=", "") })))).body, { message: JOIN_FAILURE_MESSAGE }, "expired link");
    console.log("invites test passed: same-answer invites, bound single-use tokens, rule 2 + STAFF, join links (admin only, no elevated roles, unverified accounts forced PENDING, maxUses under 20 parallel, revoke/expiry, no-op repeat), approval, two companies");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
