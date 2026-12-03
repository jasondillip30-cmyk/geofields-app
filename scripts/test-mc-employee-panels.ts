// Block 3 item 4: the Employees page's join-link and pending-approval panels (src/components/employees/
// member-access-panels.tsx). Two halves:
// 1. Contract (source): the panels call only the existing APIs, with the bodies those APIs take; new text uses
//    PRODUCT_NAME and the brand component (no hard-coded product name); the expiry field matches JOIN_LINK_MAX_DAYS;
//    every offered join-link role is one the server accepts; the page shows both panels behind employees:manage.
// 2. Flow (API, the panel's exact requests): an Admin creates a link, lists it, a person joins and waits, the Admin
//    approves one with a final role and denies another, then revokes the link; a Manager is refused the join-link
//    API (the panel hides itself for non-Admins) but can approve. Local disposable Postgres only, synthetic data.
import assert from "node:assert/strict";
import fs from "node:fs";
import { randomBytes } from "node:crypto";
import { PrismaClient } from "@prisma/client";

import { GET as listEmployees } from "../src/app/api/employees/route";
import { DELETE as revokeLink } from "../src/app/api/join-links/[linkId]/route";
import { GET as listLinks, POST as createLink } from "../src/app/api/join-links/route";
import { POST as approve } from "../src/app/api/members/[membershipId]/approve/route";
import { POST as deny } from "../src/app/api/members/[membershipId]/deny/route";
import { acceptJoinLink } from "../src/lib/auth/accounts/joining";
import { joinLinkRoleAllowed } from "../src/lib/auth/member-rules";
import { BRAND } from "../src/lib/brand";
import { JOIN_LINK_MAX_DAYS } from "../src/lib/invites";
import { assertMcTestDatabaseUrl } from "./lib/mc-test-db";
import { COMPANY_A, memberFixtures } from "./lib/mc-member-fixtures";

function checkSource() {
  const panel = fs.readFileSync("src/components/employees/member-access-panels.tsx", "utf8");
  const page = fs.readFileSync("src/app/employees/page.tsx", "utf8");
  const urls = [...panel.matchAll(/call\(`?"?([^`",]+)[`"]/g)].map((m) => m[1]).sort();
  assert.deepEqual(urls, ["/api/invites", "/api/invites", "/api/invites", "/api/join-links", "/api/join-links", "/api/join-links/${link.id}", "/api/members/${member.id}/${action}"], "existing APIs only");
  assert.match(panel, /import \{ PRODUCT_NAME \} from "@\/lib\/brand";/);
  assert.match(panel, /import \{ AppIcon \} from "@\/components\/brand\/brand";/);
  assert.ok(!panel.includes(BRAND.name) && !/GeoFields/i.test(panel), "no hard-coded product or tenant name");
  assert.ok(panel.includes(`max={${JOIN_LINK_MAX_DAYS}}`), "expiry field matches JOIN_LINK_MAX_DAYS");
  // Wave 1 (Bore): every join-link signup is PENDING, so the panel offers no "no approval" choice and never sends the flag.
  assert.ok(!/requiresApproval/.test(panel.replace(/type JoinLinkRow = \{[^}]*\};/, "")), "no requiresApproval in the form state or the create body");
  assert.ok(!/type="checkbox"/.test(panel) && !panel.includes("Joins directly"), "no approval checkbox and no 'Joins directly' label");
  assert.ok(panel.includes("Everyone who joins needs an Admin"), "the panel says approval is always needed");
  const roles = /const JOIN_LINK_ROLES: UserRole\[\] = \[([^\]]+)\]/.exec(panel)![1].match(/[A-Z]+/g)!;
  for (const role of roles) assert.ok(joinLinkRoleAllowed(role as never, "cmp_other"), `join-link role ${role} is accepted in any company`);
  assert.ok(!/qrcode|qr-code/i.test(panel), "no QR library");
  const gate = page.slice(page.indexOf('<AccessGate permission="employees:manage">\n          <PendingApprovalsPanel'));
  assert.ok(gate.startsWith('<AccessGate permission="employees:manage">') && gate.includes("<OpenInvitesPanel />") && gate.includes("<JoinLinksPanel />"), "all panels behind employees:manage");
}

async function main() {
  checkSource();
  assertMcTestDatabaseUrl();
  if (!process.env.TOTP_ENC_KEY) process.env.TOTP_ENC_KEY = randomBytes(32).toString("hex");
  const base = new PrismaClient();
  const fx = memberFixtures(base);
  try {
    assert.equal(await base.account.count(), 0, "start with an empty disposable database");
    const admin = await fx.member(COMPANY_A, "admin", "ADMIN");
    const manager = await fx.member(COMPANY_A, "manager", "MANAGER");
    const joiners = await Promise.all(["j1", "j2", "j3"].map((k) => fx.account(`${k}@example.invalid`)));
    const tAdmin = await fx.token(admin.id);
    const tManager = await fx.token(manager.id);

    // Create exactly as the panel sends it (number fields from inputs; empty max uses = null).
    const made = await fx.json(createLink(fx.req("/api/join-links", tAdmin, "POST", { role: "FIELD", requiresApproval: true, expiresInDays: Number("7"), maxUses: null })));
    assert.equal(made.status, 201, JSON.stringify(made.body));
    assert.match(made.body!.data.path, /^\/join#token=[A-Za-z0-9_-]{43}$/, "the panel shows origin + path once (token in the fragment, S3)");
    const listed = await fx.json(listLinks(fx.req("/api/join-links", tAdmin)));
    assert.deepEqual(listed.body!.data.map((l: { id: string; useCount: number; revokedAt: null }) => [l.id, l.useCount, l.revokedAt]), [[made.body!.data.id, 0, null]]);
    assert.equal((await fx.json(createLink(fx.req("/api/join-links", tAdmin, "POST", { role: "FIELD", requiresApproval: true, expiresInDays: 15, maxUses: null })))).status, 400, "over the panel's max is refused");
    assert.equal((await fx.json(listLinks(fx.req("/api/join-links", tManager)))).status, 403, "Managers do not get the join-link panel data");

    const token = String(made.body!.data.path).replace("/join#token=", "");
    for (const j of joiners) assert.equal((await acceptJoinLink(j.id, token)).ok, true);
    const people = await fx.json(listEmployees(fx.req("/api/employees", tAdmin)));
    const waiting = people.body!.data.filter((e: { status: string }) => e.status === "PENDING");
    assert.equal(waiting.length, 3, "the approvals panel lists PENDING rows from /api/employees");
    assert.ok(waiting.every((e: { email: string }) => e.email.endsWith("@example.invalid")), "with the account email");

    const act = async (t: string, id: string, action: "approve" | "deny", body: Record<string, unknown>) =>
      fx.json((action === "approve" ? approve : deny)(fx.req(`/api/members/${id}/${action}`, t, "POST", body), fx.params({ membershipId: id })));
    assert.equal((await act(tAdmin, waiting[0].id, "approve", { role: "MECHANIC" })).status, 200);
    assert.equal((await act(tManager, waiting[1].id, "approve", { role: "MANAGER" })).status, 403, "rule 2 from the Manager's role list");
    assert.equal((await act(tManager, waiting[1].id, "approve", { role: "FIELD" })).status, 200);
    assert.equal((await act(tAdmin, waiting[2].id, "deny", {})).status, 200);
    const rows = await base.user.findMany({ where: { id: { in: waiting.map((w: { id: string }) => w.id) } }, select: { id: true, status: true, role: true } });
    const byId = new Map(rows.map((r) => [r.id, [r.status, r.role]]));
    assert.deepEqual(waiting.map((w: { id: string }) => byId.get(w.id)), [["ACTIVE", "MECHANIC"], ["ACTIVE", "FIELD"], ["REMOVED", "FIELD"]]);
    const after = await fx.json(listEmployees(fx.req("/api/employees", tAdmin)));
    assert.equal(after.body!.data.filter((e: { status: string }) => e.status === "PENDING").length, 0, "panel empties");

    const revoked = await revokeLink(fx.req(`/api/join-links/${made.body!.data.id}`, tAdmin, "DELETE"), fx.params({ linkId: made.body!.data.id }));
    assert.equal(revoked.status, 200);
    const final = await fx.json(listLinks(fx.req("/api/join-links", tAdmin)));
    assert.ok(final.body!.data[0].revokedAt, "listed as revoked");
    assert.equal(final.body!.data[0].useCount, 3);
    console.log("employee panels passed: panels use only the existing APIs with PRODUCT_NAME and the brand icon; create/list/revoke links; approve/deny pending with rule 2");
  } finally {
    await base.$disconnect();
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
