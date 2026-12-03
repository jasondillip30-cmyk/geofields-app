// Employees routes rework (spec 3.3 rules 2-5, section 10 item 6; block 2). POST /api/employees is "create invite"
// (202, no password, no reviewer flag, no User row); GET lists membership status and the account email; PUT has
// no password or email edit, keeps role and active changes within rule 2 (only an Admin gives or changes Manager
// and Admin), rule 3 (nobody changes their own role or active state), rule 4 (last ACTIVE Admin, rows locked:
// two parallel demotions leave one Admin) and rule 5 (membership sessionVersion bump and AuditLog).
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";

import { GET as listEmployees, POST as createEmployee } from "../src/app/api/employees/route";
import { DELETE as deleteEmployee, PUT as updateEmployee } from "../src/app/api/employees/[employeeId]/route";
import { setAccountMailerForTests, type AccountMail } from "../src/lib/auth/accounts/mailer";
import { assertLastAdminKept, EmployeeAccessError } from "../src/lib/employee-reviewer-access";
import { INVITE_SENT_MESSAGE } from "../src/lib/invites";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { testSessionToken } from "./lib/mc-session";

const A = "cmp_geofields";

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const base = new PrismaClient();
  const mail: AccountMail[] = [];
  setAccountMailerForTests({ async send(m) { mail.push(m); } });
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const mk = async (key: string, role: "ADMIN" | "MANAGER" | "OFFICE" | "FIELD") => {
      const email = `${key}@example.invalid`;
      const account = await base.account.create({ data: { email: `acct.${email}`, firstName: "Emp", surname: key, passwordHash: "x", emailVerifiedAt: new Date() } });
      return base.user.create({ data: { companyId: A, email, fullName: `Emp ${key}`, passwordHash: "account-login-only", role, accountId: account.id } });
    };
    const [admin1, admin2, manager1, manager2, field] = await Promise.all([mk("admin1", "ADMIN"), mk("admin2", "ADMIN"), mk("manager1", "MANAGER"), mk("manager2", "MANAGER"), mk("field1", "FIELD")]);
    const tokens = new Map<string, string>();
    const tok = async (id: string) => tokens.get(id) ?? (tokens.set(id, await testSessionToken(id)), tokens.get(id)!);
    const call = async (res: Response | Promise<Response>) => { const r = await res; return { status: r.status, body: (await r.json()) as Record<string, any> }; }; // eslint-disable-line @typescript-eslint/no-explicit-any
    const req = async (actorId: string, path: string, method: string, body?: unknown) => new NextRequest("http://localhost" + path, {
      method, headers: { cookie: "gf_session=" + (await tok(actorId)), "content-type": "application/json" }, ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const post = async (actorId: string, body: object) => call(createEmployee(await req(actorId, "/api/employees", "POST", body)));
    const put = async (actorId: string, targetId: string, body: object) => {
      const res = await call(updateEmployee(await req(actorId, `/api/employees/${targetId}`, "PUT", body), { params: Promise.resolve({ employeeId: targetId }) }));
      tokens.delete(targetId); // a role or active change ends the target's sessions
      return res;
    };
    const fresh = (id: string) => base.user.findUniqueOrThrow({ where: { id } });
    const profile = async (id: string, extra: object = {}) => { const u = await fresh(id); return { fullName: u.fullName, role: u.role, isActive: u.isActive, ...extra }; };

    // POST = create invite: 202 "Invite created...", the copied link is the invite, no membership row is created.
    const usersBefore = await base.user.count();
    const r = await post(manager1.id, { email: "new.field@example.invalid", role: "FIELD" });
    assert.equal(r.status, 202, r.body.message);
    assert.equal(r.body.message, INVITE_SENT_MESSAGE);
    assert.equal(mail.at(-1)?.kind, "invite");
    assert.equal(await base.user.count(), usersBefore, "no User row before the person accepts");
    assert.equal(await base.userInvite.count({ where: { email: "new.field@example.invalid", role: "FIELD" } }), 1);
    assert.equal((await post(manager1.id, { email: "pw@example.invalid", role: "FIELD", password: "synthetic-pass-123" })).status, 400, "no admin-set passwords");
    assert.equal((await post(admin1.id, { email: "rev@example.invalid", role: "MANAGER", isSafetyReviewer: true })).status, 400, "reviewer flag after joining");
    assert.equal((await post(manager1.id, { email: "m@example.invalid", role: "MANAGER" })).status, 403, "rule 2: Manager invites a Manager");
    assert.equal((await post(manager1.id, { email: "a@example.invalid", role: "ADMIN" })).status, 403, "rule 2: Manager invites an Admin");
    assert.equal((await post(admin1.id, { email: "m@example.invalid", role: "MANAGER" })).status, 202, "Admin invites a Manager");
    assert.equal((await post(admin1.id, { email: "bad" })).status, 400);
    assert.equal(await base.user.count(), usersBefore);

    // GET: membership status and the account email; no hashes.
    await base.user.update({ where: { id: field.id }, data: { status: "PENDING" } });
    const list = await call(listEmployees(await req(admin1.id, "/api/employees", "GET")));
    assert.equal(list.status, 200);
    const fieldRow = list.body.data.find((e: { id: string }) => e.id === field.id);
    assert.equal(fieldRow.status, "PENDING");
    assert.equal(fieldRow.email, "acct.field1@example.invalid", "email through the account relation");
    assert.equal(fieldRow.passwordHash, undefined);
    assert.equal(fieldRow.accountId, undefined);
    await base.user.update({ where: { id: field.id }, data: { status: "ACTIVE" } });

    // PUT: no email edit; a password is refused; a missing role keeps the current one.
    assert.equal((await put(admin1.id, field.id, { ...(await profile(field.id)), email: "changed@example.invalid" })).status, 200);
    assert.equal((await fresh(field.id)).email, field.email, "email is not edited here");
    assert.equal((await put(admin1.id, field.id, { ...(await profile(field.id)), password: "synthetic-pass-123" })).status, 400);
    assert.equal((await put(admin1.id, field.id, { fullName: field.fullName })).status, 200);
    assert.equal((await fresh(field.id)).role, "FIELD", "no silent demotion when role is left out");
    assert.equal((await put(admin1.id, field.id, { fullName: field.fullName, role: "NOT_A_ROLE" })).status, 400);

    // Rule 2: Managers do not give or change Manager / Admin; they may still edit a Manager's profile.
    assert.equal((await put(manager1.id, field.id, await profile(field.id, { role: "MANAGER" }))).status, 403, "Manager promotes to Manager");
    assert.equal((await put(manager1.id, manager2.id, await profile(manager2.id, { role: "FIELD" }))).status, 403, "Manager demotes a Manager");
    assert.equal((await put(manager1.id, manager2.id, await profile(manager2.id, { isActive: false }))).status, 403, "Manager deactivates a Manager");
    assert.equal((await call(deleteEmployee(await req(manager1.id, `/api/employees/${manager2.id}`, "DELETE"), { params: Promise.resolve({ employeeId: manager2.id }) }))).status, 403, "Manager removes a Manager");
    assert.equal((await put(manager1.id, manager2.id, await profile(manager2.id, { title: "Lead" }))).status, 200, "Manager edits a Manager's profile");
    const m2 = await fresh(manager2.id);
    assert.equal(m2.role, "MANAGER");
    assert.equal(m2.isActive, true);
    assert.equal((await put(manager1.id, field.id, await profile(field.id, { role: "OFFICE" }))).status, 200, "Manager changes Field to Office");
    // Rule 3: nobody changes their own role or active state.
    assert.equal((await put(admin1.id, admin1.id, await profile(admin1.id, { isActive: false }))).status, 403, "Admin deactivates self");
    assert.equal((await put(manager1.id, manager1.id, await profile(manager1.id, { isActive: false }))).status, 403, "Manager deactivates self");
    assert.equal((await call(deleteEmployee(await req(admin1.id, `/api/employees/${admin1.id}`, "DELETE"), { params: Promise.resolve({ employeeId: admin1.id }) }))).status, 403, "Admin removes self");
    // Rule 5: role change bumps the membership sessionVersion and writes AuditLog.
    const before = await fresh(manager2.id);
    assert.equal((await put(admin1.id, manager2.id, await profile(manager2.id, { role: "OFFICE" }))).status, 200, "Admin demotes a Manager");
    assert.equal((await fresh(manager2.id)).sessionVersion, before.sessionVersion + 1);
    assert.equal(await base.auditLog.count({ where: { module: "employees", entityId: manager2.id, action: "change_role" } }), 1);
    assert.equal((await put(admin1.id, manager2.id, await profile(manager2.id, { isActive: false }))).status, 200);
    assert.equal(await base.auditLog.count({ where: { module: "employees", entityId: manager2.id, action: "deactivate_member" } }), 1);

    // Rule 4: the guard itself, then two parallel demotions by the two Admins of each other leave one active Admin.
    const access = (id: string) => ({ id, role: "ADMIN" as const, isActive: true, isSafetyReviewer: false, fullName: "x" });
    assert.throws(() => assertLastAdminKept(["a1"], access("a1"), { role: "MANAGER", isActive: true }), (e) => e instanceof EmployeeAccessError && e.status === 409);
    assert.throws(() => assertLastAdminKept(["a1"], access("a1"), "delete"), (e) => e instanceof EmployeeAccessError && e.status === 409);
    assert.doesNotThrow(() => assertLastAdminKept(["a1", "a2"], access("a1"), { role: "MANAGER", isActive: true }));
    assert.doesNotThrow(() => assertLastAdminKept(["a1"], access("a1"), { role: "ADMIN", isActive: true }));
    await tok(admin1.id); await tok(admin2.id);
    const [p1, p2] = await Promise.all([
      put(admin1.id, admin2.id, await profile(admin2.id, { role: "MANAGER" })),
      put(admin2.id, admin1.id, await profile(admin1.id, { role: "MANAGER" }))
    ]);
    const statuses = [p1.status, p2.status].sort();
    assert.equal(statuses[0], 200, JSON.stringify([p1, p2]));
    assert.ok(statuses[1] === 401 || statuses[1] === 403 || statuses[1] === 409, JSON.stringify([p1, p2]));
    assert.equal(await base.user.count({ where: { companyId: A, role: "ADMIN", isActive: true, status: "ACTIVE" } }), 1, "one active Admin left");
    console.log("employees test passed: POST is create invite (202, no password, no row), GET status + account email, PUT without password/email, rule 2 Manager limits, rule 3 self, rule 4 last Admin under parallel demotions, rule 5 msv + audit");
  } finally {
    setAccountMailerForTests(null);
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
