// Sentinel phase-2 F6: arch:guard rule "session-version" (user writes that change role/isActive/passwordHash
// must bump sessionVersion) plus the sessionVersionBump helper. No database.
import assert from "node:assert/strict";

import { sessionVersionBump } from "../src/lib/auth/session-version";
import { checkRepoSessionVersion, findSessionVersionViolations } from "./lib/session-version-guard";

assert.deepEqual(checkRepoSessionVersion(), [], "the repository is clean");

// Helper.
assert.deepEqual(sessionVersionBump({}), {});
assert.deepEqual(sessionVersionBump({ roleChanged: false, activeChanged: false, passwordChanged: false }), {});
for (const c of [{ roleChanged: true }, { activeChanged: true }, { passwordChanged: true }]) {
  assert.deepEqual(sessionVersionBump(c), { sessionVersion: { increment: 1 } });
}

// Guard.
const run = (text: string, file = "src/app/api/x/route.ts") => findSessionVersionViolations([{ file, text }]);
const bad = (text: string, re: RegExp) => { const v = run(text); assert.equal(v.length, 1, text + " -> " + v.join("|")); assert.match(v[0], re); };

assert.deepEqual(run("await tx.user.update({ where: { id }, data: { role, ...sessionVersionBump({ roleChanged: true }) } });"), []);
assert.deepEqual(run("await prisma.user.update({ where: { id }, data: { role, isActive, sessionVersion: { increment: 1 } } });"), []);
assert.deepEqual(run("await prisma.user.update({ where: { id }, data: { fullName: 'x', phone } });"), [], "non-sensitive update is fine");
assert.deepEqual(run("await prisma.user.create({ data: { role, isActive, passwordHash } });"), [], "creates are fine");
assert.deepEqual(run("// await prisma.user.update({ data: { role } })"), [], "comments are ignored");
assert.deepEqual(run("await prisma.user.update({ data: { role: 'ADMIN' } });", "scripts/test-x.ts"), [], "test files are exempt");

bad("await tx.user.update({ where: { id }, data: { role } });", /without sessionVersion/);
bad("await prisma.user.update({ where: { id }, data: { isActive: false } });", /without sessionVersion/);
bad("await prisma.user.updateMany({ where: { companyId }, data: { passwordHash: h } });", /without sessionVersion/);
bad("await prisma.user.upsert({ where: { id }, create: { role }, update: { role: 'FIELD' } });", /without sessionVersion/);
bad("await prisma.user.update({ where: { id }, data });", /needs an inline/);
bad("await prisma.user.update({\n where: { id },\n data: {\n  fullName,\n  ...(x ? { passwordHash } : {})\n }\n});", /without sessionVersion/);
// `sessionVersion` mentioned only in `where` or `select` does not satisfy the rule.
bad("await prisma.user.update({ where: { id, sessionVersion: 1 }, data: { role } });", /without sessionVersion/);

console.log("session version guard passed: repo clean; role/isActive/passwordHash writes without sessionVersion are caught");
