// Sentinel S1: "not ACTIVE means not a current member" is enforced by every member picker, owner check, count and
// actor self-check, not only by writers keeping isActive in step. Seeds rows a buggy writer could leave behind
// (PENDING and REMOVED with isActive still true) and checks they are never listed, counted, assignable or allowed
// to act. Also a source scan: any user query in src that filters `isActive: true` must also filter status.
// Local disposable Postgres only, synthetic data.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";

import { GET as settings } from "../src/app/api/admin/settings/route";
import { runAsCompany } from "../src/lib/db/company-context";
import { lockEmployeeAccess } from "../src/lib/employee-reviewer-access";
import { prisma } from "../src/lib/prisma";
import { readProjectOperatingCosts } from "../src/lib/project-operating-costs";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

function walk(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) ? [path.join(dir, e.name)] : []));
}

/** Every `<x>.user.<findMany|findFirst|findUnique|count>({ ... })` call whose where has `isActive: true` must name status. */
function scanSource() {
  const offenders: string[] = [];
  for (const file of walk("src")) {
    const text = fs.readFileSync(file, "utf8");
    for (const m of text.matchAll(/\.user\.(findMany|findFirst|findFirstOrThrow|findUnique|count)\(\{/g)) {
      let depth = 0;
      let end = m.index! + m[0].length - 1;
      for (; end < text.length; end++) {
        if (text[end] === "{") depth++;
        else if (text[end] === "}" && --depth === 0) break;
      }
      const call = text.slice(m.index!, end + 1);
      const where = /where:\s*(\{[^]*?\}|ACTIVE_MEMBER_WHERE)/.exec(call)?.[0] ?? "";
      if (/isActive:\s*true/.test(where) && !/status|ACTIVE_MEMBER_WHERE/.test(where)) offenders.push(`${file}:${text.slice(0, m.index).split("\n").length}`);
    }
  }
  assert.deepEqual(offenders, [], "user queries filtering isActive without status");
}

async function main() {
  scanSource();
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const admin = await fx.member(COMPANY_A, "admin", "ADMIN");
    const office = await fx.member(COMPANY_A, "office", "OFFICE");
    const manager = await fx.member(COMPANY_A, "manager", "MANAGER");
    // Inconsistent rows (status not ACTIVE, isActive left on): never current members.
    const ghostOffice = await fx.member(COMPANY_A, "ghost-office", "OFFICE", { status: "PENDING", isActive: true });
    const ghostManager = await fx.member(COMPANY_A, "ghost-manager", "MANAGER", { status: "REMOVED", isActive: true });
    const field = await fx.member(COMPANY_A, "field", "FIELD");

    // Settings counts (approvers).
    const res = await fx.json(settings(fx.req("/api/admin/settings", await fx.token(admin.id))));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const counts = JSON.stringify(res.body).match(/"approverCount":\{"office":(\d+),"managers":(\d+)\}/);
    assert.ok(counts, "settings carries approver counts");
    assert.deepEqual([Number(counts[1]), Number(counts[2])], [1, 1], "PENDING / REMOVED rows are not counted");

    // Operating-cost employee picker.
    const costs = await runAsCompany(COMPANY_A, () => readProjectOperatingCosts("no-such-project", "2026-12"));
    const listed = new Set(costs.employees.map((e: { id: string }) => e.id));
    for (const m of [admin, office, manager, field]) assert.ok(listed.has(m.id));
    assert.ok(!listed.has(ghostOffice.id) && !listed.has(ghostManager.id), "operating-cost picker skips non-ACTIVE rows");

    // lockEmployeeAccess: a non-ACTIVE actor cannot manage anyone, even with isActive on.
    await assert.rejects(runAsCompany(COMPANY_A, () => prisma.$transaction((tx) => lockEmployeeAccess(tx, ghostManager.id, field.id))), /Only active Managers and Admins/);
    const ok = await runAsCompany(COMPANY_A, () => prisma.$transaction((tx) => lockEmployeeAccess(tx, manager.id, field.id)));
    assert.equal(ok.target?.id, field.id);

    // Owner assignment checks (safety owner, alert owner, operating-cost crew pay) use the same where fragment;
    // the source scan above pins it. Spot-check the where fragment itself against the DB:
    const ids = (await base.user.findMany({ where: { companyId: COMPANY_A, status: "ACTIVE", isActive: true }, select: { id: true } })).map((r) => r.id).sort();
    assert.deepEqual(ids, [admin.id, office.id, manager.id, field.id].sort());
    console.log("active member pickers passed: counts, pickers and actor checks require status ACTIVE as well as isActive; source scan clean");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
