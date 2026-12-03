// Accounts guard (spec 1, 6, 10 item 3): no PII columns on account models, no single-column unique on User
// except id, and only src/lib/auth/accounts/* touches the account delegates. No database.
import assert from "node:assert/strict";

import { checkAccountBoundary, checkAccountSchema, checkRepoAccounts } from "./lib/account-guard";

assert.deepEqual(checkRepoAccounts(), [], "the repository is clean");

const account = (extra: string) => `model Account {\n  id String @id\n  email String @unique\n${extra}}\nmodel User {\n  id String @id\n  companyId String\n  email String\n  @@unique([companyId, email])\n}\n`;
assert.deepEqual(checkAccountSchema(account("")), []);
for (const col of ["dateOfBirth DateTime?", "dob String?", "nationalId String?", "idNumber String?", "passportNo String?", "homeAddress String?", "bankAccount String?", "iban String?", "cardNumber String?"]) {
  assert.match(checkAccountSchema(account(`  ${col}\n`)).join(), /never store birth dates/, col);
}
assert.match(checkAccountSchema(account("").replace("  email String\n  @@unique", "  email String @unique\n  @@unique")).join(), /User\.email: no single-column unique/);
assert.match(checkAccountSchema(account("").replace("@@unique([companyId, email])", "@@unique([email])")).join(), /single-column unique/);

const files = (file: string, text: string) => checkAccountBoundary([{ file, text }]);
assert.deepEqual(files("src/lib/auth/accounts/accounts.ts", "await unscopedPrisma.account.findUnique({ where: { email } });"), []);
assert.deepEqual(files("scripts/backfill-accounts.ts", "await db.account.create({ data });"), [], "scripts are outside the rule");
assert.deepEqual(files("src/app/api/x/route.ts", "// prisma.account.findMany()"), [], "comments are ignored");
for (const call of ["prisma.account.findMany()", "tx.loginSession.update({})", "db.accountToken.create({})", "x.accountEvent.count()", "y.accountIdentity.upsert({})", "z.accountRecoveryCode.deleteMany({})"]) {
  assert.match(files("src/app/api/x/route.ts", `await ${call};`).join(), /outside src\/lib\/auth\/accounts\//, call);
}

console.log("account guard passed: repo clean; PII columns, single-column User uniques and account-table access outside src/lib/auth/accounts/ are caught");
