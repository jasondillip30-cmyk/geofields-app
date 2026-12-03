// Wave 1 (Sentinel M1 part 2, NOT approved by Jason yet): the backfill's --verify-active-staff flag. Off by default; when given it sets
// emailVerifiedAt only for accounts of ACTIVE legacy staff (not disabled, not placeholder-membership accounts made by the new join
// flows, not pending), logs one masked line per account, is idempotent, and --preflight with the flag reports the count and writes nothing.
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";

import { MEMBERSHIP_NO_PASSWORD } from "../src/lib/auth/accounts/joining";
import { LEGACY_MEMBERSHIP_PLACEHOLDER } from "./lib/account-backfill";
import { parseBackfillArgs, runBackfillCli } from "./lib/backfill-cli";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";

const A = "cmp_geofields";

async function main() {
  assert.equal(LEGACY_MEMBERSHIP_PLACEHOLDER, MEMBERSHIP_NO_PASSWORD, "the script's copy of the placeholder equals the app's");
  assert.equal(parseBackfillArgs([]).verifyActiveStaff, false, "off by default");
  assert.equal(parseBackfillArgs(["--verify-active-staff"]).verifyActiveStaff, true);
  assertMcTestDatabaseUrl();
  const db = new PrismaClient();
  const env = { DATABASE_URL: process.env.DATABASE_URL };
  const hash = "$2a$10$syntheticsyntheticsyntheticsyntheticsyntheticsynthe";
  try {
    const mk = (email: string, fullName: string, role: "ADMIN" | "MANAGER" | "FIELD", extra: Record<string, unknown> = {}) =>
      db.user.create({ data: { companyId: A, email, fullName, passwordHash: hash, role, ...extra } });
    const admin = await mk("admin.staff@example.invalid", "Admin Staff", "ADMIN");
    const manager = await mk("manager.staff@example.invalid", "Manager Staff", "MANAGER");
    const field = await mk("field.staff@example.invalid", "Field Staff", "FIELD");
    const gone = await mk("gone.staff@example.invalid", "Gone Staff", "FIELD", { isActive: false });
    const pending = await mk("pending.staff@example.invalid", "Pending Staff", "FIELD", { status: "PENDING", isActive: false });
    const removed = await mk("removed.staff@example.invalid", "Removed Staff", "FIELD", { status: "REMOVED", isActive: false });

    // Default run: backfill only, nothing verified.
    const lines: string[] = [];
    const first = await runBackfillCli(db, [], env, (l) => lines.push(l));
    assert.equal(first.exitCode, 0);
    assert.equal(first.output.verifiedActiveStaff, undefined);
    assert.equal(lines.length, 0, "no verify log lines without the flag");
    assert.equal(await db.account.count({ where: { emailVerifiedAt: { not: null } } }), 0, "emailVerifiedAt stays null by default");

    // An account made by a join/invite flow: placeholder membership, unverified (a normal PENDING-or-ACTIVE new member).
    const newAcct = await db.account.create({ data: { email: "new.member@example.invalid", firstName: "New", surname: "Member", passwordHash: hash } });
    await mk("new.member@example.invalid", "New Member", "FIELD", { accountId: newAcct.id, passwordHash: MEMBERSHIP_NO_PASSWORD });

    // Preflight with the flag: reports the count, writes nothing.
    const pre = await runBackfillCli(db, ["--preflight", "--verify-active-staff"], env, (l) => lines.push(l));
    assert.equal(pre.output.activeStaffToVerify, 3, "admin, manager, field (active legacy staff)");
    assert.equal(lines.length, 0);
    assert.equal(await db.account.count({ where: { emailVerifiedAt: { not: null } } }), 0);

    // With the flag: exactly the active legacy staff, one masked log line each.
    const second = await runBackfillCli(db, ["--verify-active-staff"], env, (l) => lines.push(l));
    assert.equal(second.output.verifiedActiveStaff, 3);
    const accountOf = async (u: { id: string }) => db.account.findFirstOrThrow({ where: { memberships: { some: { id: u.id } } } });
    for (const u of [admin, manager, field]) assert.ok((await accountOf(u)).emailVerifiedAt, `${u.role} account verified`);
    for (const u of [gone, pending, removed]) assert.equal((await accountOf(u)).emailVerifiedAt, null, "disabled / pending / removed stay unverified");
    assert.equal((await db.account.findUniqueOrThrow({ where: { id: newAcct.id } })).emailVerifiedAt, null, "a join/invite-flow account is never touched");
    assert.equal(lines.length, 3, "one log line per verified account");
    assert.ok(lines.every((l) => /^verify-active-staff: account \w+ \(\w\*\*\*@example\.invalid\) emailVerifiedAt set$/.test(l)), lines.join("|"));
    assert.ok(lines.join().includes((await accountOf(admin)).id), "the line carries the account id");
    assert.ok(!lines.join().includes("admin.staff") && !lines.join().includes("hash"), "no full email, no secrets in the log");

    // Idempotent: nothing left to verify, nothing logged, the first timestamps are kept.
    const stamp = (await accountOf(admin)).emailVerifiedAt;
    lines.length = 0;
    const third = await runBackfillCli(db, ["--verify-active-staff"], env, (l) => lines.push(l));
    assert.equal(third.output.verifiedActiveStaff, 0);
    assert.equal(lines.length, 0);
    assert.deepEqual((await accountOf(admin)).emailVerifiedAt, stamp);
    console.log("verify-active-staff passed: off by default; with the flag only ACTIVE legacy staff accounts get emailVerifiedAt (disabled, pending, removed and join-flow accounts untouched), one masked log line each, idempotent, preflight counts and writes nothing");
  } finally {
    await db.$disconnect();
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
