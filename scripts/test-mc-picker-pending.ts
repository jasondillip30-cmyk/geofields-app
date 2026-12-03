// Block 3 item 3 (Sentinel B2-02, pickers): a membership waiting for approval is not in the person's own company
// picker (/api/account/memberships). A pending-only account sees an empty list (the "ask your Admin" note) and
// lands on the picker with nothing to enter; after approval the company appears and can be entered. A person with
// one ACTIVE and one PENDING membership sees only the ACTIVE one. Removed memberships stay hidden too.
// Local disposable Postgres only, synthetic data.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { hash } from "bcryptjs";

import { GET as listMemberships } from "../src/app/api/account/memberships/route";
import { POST as login } from "../src/app/api/auth/login/route";
import { approveMembership } from "../src/lib/members";
import { runAsCompany } from "../src/lib/db/company-context";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const PW = "Picker-pending-pass-9";

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  let ip = 0;
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const B = await fx.company("cmp_mc_pk_b", "Bravo Drilling");
    const C = await fx.company("cmp_mc_pk_c", "Charlie Drilling");
    const admin = await fx.member(COMPANY_A, "admin", "ADMIN");
    const passwordHash = await hash(PW, 10);
    const only = await base.account.create({ data: { email: "only@example.invalid", firstName: "Only", surname: "Pending", passwordHash, emailVerifiedAt: new Date() } });
    const mixed = await base.account.create({ data: { email: "mixed@example.invalid", firstName: "Mixed", surname: "Member", passwordHash, emailVerifiedAt: new Date() } });
    const mk = (companyId: string, accountId: string, email: string, status: "ACTIVE" | "PENDING" | "REMOVED") =>
      base.user.create({ data: { companyId, accountId, email, fullName: email, passwordHash: "account-login-only", role: "FIELD", status, isActive: status === "ACTIVE" } });
    const onlyA = await mk(COMPANY_A, only.id, only.email, "PENDING");
    await mk(B, mixed.id, mixed.email, "ACTIVE");
    await mk(COMPANY_A, mixed.id, mixed.email, "PENDING");
    await mk(C, mixed.id, mixed.email, "REMOVED");

    const signIn = async (email: string) => {
      const res = await login(new Request("http://localhost/api/auth/login", {
        method: "POST", headers: { "content-type": "application/json", "x-forwarded-for": `198.18.1.${++ip}` }, body: JSON.stringify({ email, password: PW })
      }));
      assert.equal(res.status, 200, `sign in ${email}`);
      const cookie = /gf_session=([^;]+)/.exec(res.headers.get("set-cookie") ?? "")?.[1];
      assert.ok(cookie);
      return { body: await res.json(), cookie };
    };
    const picker = async (cookie: string) => {
      const res = await fx.json(listMemberships(fx.req("/api/account/memberships", cookie)));
      assert.equal(res.status, 200);
      return res.body!.memberships as Array<{ id: string; companyName: string; state: string; available: boolean }>;
    };

    const first = await signIn(only.email);
    assert.deepEqual(await picker(first.cookie), [], "pending-only: nothing listed");

    const both = await signIn(mixed.email);
    assert.deepEqual((await picker(both.cookie)).map((m) => [m.companyName, m.state, m.available]), [["Bravo Drilling", "active", true]], "only the ACTIVE membership");

    await runAsCompany(COMPANY_A, () => approveMembership(admin.id, onlyA.id, undefined));
    const approved = await signIn(only.email);
    const after = await picker(approved.cookie);
    assert.deepEqual(after.map((m) => [m.id, m.state, m.available]), [[onlyA.id, "active", true]], "listed once approved");
    console.log("picker pending passed: PENDING (and REMOVED) memberships are not in the person's own picker; approved ones are");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
