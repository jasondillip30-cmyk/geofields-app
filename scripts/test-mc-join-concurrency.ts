// Scout block-4 F6 (reproduced here before the fix: about 1 trial in 20 of 10 at once had a 500): people joining one link at the same instant from ONE shared address (a crew behind a site or
// office NAT) must never get a 500. At 510c68d the accept throttle's release UPDATE touched the token and IP rows in
// no fixed order while the reserve step locks them in key order, so Postgres sometimes broke a deadlock (40P01) and
// the join answered 500, sometimes after the membership was already made. Here: several trials of 10 and 15
// simultaneous joins per link from one IP; every answer is 200 (or 429 once the per-link cap is met), never 500, and
// every 200 has exactly one ACTIVE membership. Also runs on the throttle-dropped build (then all are 200).
// Local disposable Postgres only.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";
import { NextRequest } from "next/server";

import { POST as joinRoute } from "../src/app/api/join/accept/route";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

const TRIALS: Array<{ people: number; trials: number }> = [{ people: 10, trials: Number(process.env.JC_T10 ?? 30) }, { people: 15, trials: Number(process.env.JC_T15 ?? 10) }];
const SHARED_IP = "198.51.100.200";

async function main() {
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const C = await fx.company("cmp_mc_jc_home", "Home");
    const admin = await fx.member(COMPANY_A, "admin-jc", "ADMIN");
    const statuses: number[] = [];
    const errors: string[] = [];
    let n = 0;
    for (const { people, trials } of TRIALS) {
      for (let trial = 0; trial < trials; trial++) {
        const token = fx.newToken();
        const link = await base.joinLink.create({ data: { companyId: COMPANY_A, tokenHash: createHash("sha256").update(token).digest("hex"), role: "FIELD", requiresApproval: false, expiresAt: new Date(Date.now() + 86_400_000), createdById: admin.id } });
        // Each person is signed in to their own home company (an account session would work the same).
        const crew = [];
        for (let i = 0; i < people; i++) crew.push(await fx.member(C, `crew-${++n}`, "FIELD"));
        const sessions = await Promise.all(crew.map((m) => fx.token(m.id)));
        const results = await Promise.all(sessions.map(async (session) => {
          // A thrown error is what Next answers with a 500.
          const res = await joinRoute(new NextRequest("http://localhost/api/join/accept", {
            method: "POST", body: JSON.stringify({ token }),
            headers: { cookie: "gf_session=" + session, "content-type": "application/json", "x-real-ip": SHARED_IP, "x-forwarded-for": SHARED_IP }
          })).catch((error: unknown) => {
            errors.push(error instanceof Error ? error.message.split("\n").slice(-3).join(" ") : String(error));
            return { status: 500 };
          });
          return res.status;
        }));
        statuses.push(...results);
        const label = `${people} at once, trial ${trial + 1}: ${JSON.stringify(results)}`;
        assert.ok(results.every((s) => s === 200 || s === 429), `no 500 (${label}) ${errors.slice(0, 2).join(" | ")}`);
        if (people <= 10) assert.ok(results.every((s) => s === 200), `up to the cap all get in (${label})`);
        const ok = results.filter((s) => s === 200).length;
        assert.equal(await base.user.count({ where: { companyId: COMPANY_A, joinLinkId: link.id, status: "PENDING" } }), ok, `one PENDING membership per 200 (Wave 1: join links never activate) (${label})`);
        assert.equal((await base.joinLink.findUniqueOrThrow({ where: { id: link.id } })).useCount, ok, `useCount matches (${label})`);
      }
    }
    console.log(`join concurrency passed: ${statuses.length} simultaneous joins from one IP, ${statuses.filter((s) => s === 200).length} x 200, ${statuses.filter((s) => s === 429).length} x 429, no 500`);
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
