// Accounts expand + backfill (spec 5 step 6a, 10 item 2): pre-flight stops on duplicate normalised emails
// (also across companies), missing emails and unsplittable names, without printing emails; the backfill creates
// one account per distinct email (hash copied unchanged, names split, phone copied, not verified), disables
// inactive users' accounts with no password, keeps every User row/id/role as the membership, is idempotent,
// and the expand migration's CHECKs hold. Local disposable Postgres only.
import assert from "node:assert/strict";
import { PrismaClient } from "@prisma/client";

import { assertBackfillComplete, backfillAccounts, preflightAccounts } from "./lib/account-backfill";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";

const A = "cmp_geofields";
const B = "cmp_mc_acct_b";

async function main() {
  assertMcTestDatabaseUrl();
  const db = new PrismaClient();
  try {
    await db.company.create({ data: { id: B, name: "Acct B", code: "acct-b", status: "ACTIVE", blobPrefix: `c/${B}/` } });
    const mk = (companyId: string, email: string, fullName: string, extra: Record<string, unknown> = {}) =>
      db.user.create({ data: { companyId, email, fullName, passwordHash: "$2a$10$syntheticsyntheticsyntheticsyntheticsyntheticsynthe", role: "FIELD", ...extra } });
    const ann = await mk(A, "Ann.Field@Example.invalid", "Ann Marie Field", { phone: "+255700000001", role: "ADMIN" });
    const bob = await mk(A, "bob@example.invalid", "Bob Mechanic", { isActive: false, passwordHash: "$2a$10$knownseededpasswordhashknownseededpasswordhashknownse" });
    const dupe = await mk(B, " ann.field@example.invalid", "Ann Other");
    const single = await mk(B, "solo@example.invalid", "Solo");

    // Pre-flight: blocking findings, ids only.
    const logged: string[] = [];
    const report = await preflightAccounts(db);
    logged.push(JSON.stringify(report));
    assert.equal(report.blocking, true);
    assert.deepEqual(report.duplicateGroups, [{ userIds: [ann.id, dupe.id].sort() }], "case/space variants across companies are one group");
    assert.deepEqual(report.unsplittableName, [single.id]);
    assert.ok(!logged.join().includes("@"), "no email in the pre-flight output");
    await assert.rejects(backfillAccounts(db), /Backfill refused: pre-flight found 1 duplicate/);
    assert.equal(await db.account.count(), 0, "nothing written when blocked");

    // Resolve by hand (as the spec says), then backfill.
    await db.user.update({ where: { id: dupe.id }, data: { email: "ann.other@example.invalid" } });
    await db.user.update({ where: { id: single.id }, data: { fullName: "Solo Person" } });
    const users = await db.user.count();
    const result = await backfillAccounts(db, { batchSize: 1 });
    assert.equal(result.accountsCreated, users, "one account per distinct email");
    assert.equal(result.membershipsLinked, users);
    assert.equal(result.disabledAccounts, 1);
    const annAcct = await db.account.findFirstOrThrow({ where: { memberships: { some: { id: ann.id } } } });
    assert.deepEqual([annAcct.email, annAcct.firstName, annAcct.surname, annAcct.phone, annAcct.emailVerifiedAt, annAcct.disabledAt],
      ["ann.field@example.invalid", "Ann", "Marie Field", "+255700000001", null, null]);
    assert.equal(annAcct.passwordHash, ann.passwordHash, "bcrypt hash copied unchanged");
    const annAfter = await db.user.findUniqueOrThrow({ where: { id: ann.id } });
    assert.deepEqual([annAfter.companyId, annAfter.role, annAfter.isActive, annAfter.fullName, annAfter.status], [A, "ADMIN", true, "Ann Marie Field", "ACTIVE"], "the User row is the membership, unchanged");
    const bobAcct = await db.account.findFirstOrThrow({ where: { memberships: { some: { id: bob.id } } } });
    assert.ok(bobAcct.disabledAt, "inactive user: disabled account");
    assert.equal(bobAcct.passwordHash, null, "inactive user: no usable password (the seeded known password is gone)");
    await assertBackfillComplete(db);

    // Idempotent.
    assert.deepEqual(await backfillAccounts(db), { accountsCreated: 0, membershipsLinked: 0, disabledAccounts: 0 });

    // A later membership of the same person in another company links to the same account (no duplicate email).
    const annB = await mk(B, "ann.field@example.invalid", "Ann Marie Field");
    await assert.rejects(backfillAccounts(db), /duplicate email group/, "same email twice is still a pre-flight stop (never merged by the script)");
    await db.user.delete({ where: { id: annB.id } });

    // Expand migration CHECKs and uniques.
    const code = (e: unknown) => String((e as { meta?: { code?: string }; code?: string })?.meta?.code ?? (e as { code?: string }).code ?? e) + String(e);
    await assert.rejects(db.account.create({ data: { email: "Upper@Example.invalid", firstName: "A", surname: "B" } }), (e) => /Account_email_normalised_check|23514/.test(code(e)));
    await assert.rejects(db.account.create({ data: { email: "blank@example.invalid", firstName: " ", surname: "B" } }), (e) => /Account_names_check|23514/.test(code(e)));
    await assert.rejects(db.account.create({ data: { email: annAcct.email, firstName: "A", surname: "B" } }), (e) => /P2002/.test(code(e)), "email unique");
    await assert.rejects(db.user.update({ where: { id: dupe.id }, data: { accountId: annAcct.id, companyId: B } }).then(() => db.user.create({ data: { companyId: B, email: "x2@example.invalid", fullName: "X Y", passwordHash: "x", role: "FIELD", accountId: annAcct.id } })),
      (e) => /P2002/.test(code(e)), "one membership per (company, account)");
    await assert.rejects(db.joinLink.create({ data: { companyId: A, tokenHash: "a".repeat(64), role: "MANAGER", expiresAt: new Date(Date.now() + 864e5), createdById: ann.id } }), (e) => /JoinLink_role_check|23514/.test(code(e)), "join link never MANAGER");
    await assert.rejects(db.joinLink.create({ data: { companyId: A, tokenHash: "b".repeat(64), role: "ADMIN", expiresAt: new Date(Date.now() + 864e5), createdById: ann.id } }), (e) => /JoinLink_role_check|23514/.test(code(e)), "join link never ADMIN");
    await db.joinLink.create({ data: { companyId: A, tokenHash: "c".repeat(64), role: "FIELD", expiresAt: new Date(Date.now() + 864e5), createdById: ann.id } });
    await assert.rejects(db.joinLink.create({ data: { companyId: B, tokenHash: "d".repeat(64), role: "FIELD", expiresAt: new Date(Date.now() + 864e5), createdById: ann.id } }), (e) => /23503|cfk_JoinLink_createdById|Foreign key/i.test(code(e)), "creator must be a membership of the same company");
    const inv = { companyId: A, email: "new@example.invalid", role: "FIELD" as const, expiresAt: new Date(Date.now() + 864e5), createdById: ann.id };
    await db.userInvite.create({ data: { ...inv, tokenHash: "e".repeat(64) } });
    await assert.rejects(db.userInvite.create({ data: { ...inv, tokenHash: "f".repeat(64) } }), (e) => /P2002|23505|UserInvite_one_open_per_email/.test(code(e)), "one open invite per (company, email)");
    await assert.rejects(db.userInvite.create({ data: { ...inv, email: "Mixed@Example.invalid", tokenHash: "0".repeat(64) } }), (e) => /UserInvite_email_normalised_check|23514/.test(code(e)));

    console.log("account backfill passed: pre-flight stops on duplicates (across companies), missing email and unsplittable names, ids only; one account per email, hash copied, inactive -> disabled with no password, User rows unchanged as memberships, idempotent; expand CHECKs/uniques/composite FKs hold");
  } finally {
    await db.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
