// GF-6 follow-up (3): Approvals page buttons must match the same policy functions the
// server uses. This test drives canActOnStockUsage / canActOnRequisition / canActOnDrillingReport
// (the helpers the page imports) and checks that the page is wired to them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  canActOnDrillingReport,
  canActOnRequisition,
  canActOnStockUsage
} from "../src/lib/auth/approval-ui";
import type { WorkflowCapabilities } from "../src/lib/auth/workflow-capabilities";

const defaultCaps = (): WorkflowCapabilities => ({
  canDecideDrillingReports: true,
  canApproveOwnDrillingReport: true,
  canApproveOwnRestock: false, // S4 default OFF
  canApproveOwnStockUse: true, // S5 default ON
  canDecideOfficeStockUse: false
});

const officeCaps = (overrides: Partial<WorkflowCapabilities> = {}): WorkflowCapabilities => ({
  ...defaultCaps(),
  canDecideOfficeStockUse: true, // Office always has inventory:approve
  ...overrides
});

const managerCapsS5off = (): WorkflowCapabilities => ({
  ...defaultCaps(),
  canApproveOwnStockUse: false,
  canDecideOfficeStockUse: true
});

function stock(
  role: string,
  actorId: string,
  requestedById: string,
  requesterRole: string,
  action: "approve" | "issue" | "reject",
  caps: WorkflowCapabilities | null
) {
  return canActOnStockUsage({ role, actorId, requestedById, requesterRole, action, capabilities: caps });
}

function restock(role: string, actorId: string, submittedById: string, caps: WorkflowCapabilities | null) {
  return canActOnRequisition({
    role,
    actorId,
    requisition: { type: "INVENTORY_STOCK_UP", submittedBy: { userId: submittedById } },
    capabilities: caps
  });
}

function report(
  role: string,
  actorId: string,
  submittedById: string,
  action: "approve" | "reject",
  caps: WorkflowCapabilities | null
) {
  return canActOnDrillingReport({ role, actorId, submittedById, action, capabilities: caps });
}

function main() {
  const manager = "mgr-a";
  const otherManager = "mgr-b";
  const office1 = "off-1";
  const office2 = "off-2";
  const field = "field-1";
  const mechanic = "mech-1";
  const admin = "adm-1";

  // ---- S5 OFF: a Manager sees approve/reject on Office-created rows only ----
  const s5offMgr = managerCapsS5off();
  assert.equal(stock("MANAGER", manager, office1, "OFFICE", "approve", s5offMgr), true, "S5 off: Manager approves Office row");
  assert.equal(stock("MANAGER", manager, office1, "OFFICE", "reject", s5offMgr), true, "S5 off: Manager rejects Office row");
  assert.equal(stock("MANAGER", manager, field, "FIELD", "approve", s5offMgr), false, "S5 off: Manager must not see Field row");
  assert.equal(stock("MANAGER", manager, field, "FIELD", "reject", s5offMgr), false, "S5 off: Manager must not reject Field row");
  assert.equal(stock("MANAGER", manager, mechanic, "MECHANIC", "approve", s5offMgr), false, "S5 off: Manager must not see Mechanic row");
  assert.equal(stock("MANAGER", manager, mechanic, "MECHANIC", "reject", s5offMgr), false, "S5 off: Manager must not reject Mechanic row");
  assert.equal(stock("MANAGER", manager, manager, "MANAGER", "approve", s5offMgr), false, "S5 off: Manager must not approve a Manager-created row");
  // Office still approves Field/Mechanic and another Office user's request; not their own approve/issue.
  const s5offOffice = officeCaps({ canApproveOwnStockUse: false });
  assert.equal(stock("OFFICE", office1, office1, "OFFICE", "approve", s5offOffice), false, "S5 off: Office hidden on own approve");
  assert.equal(stock("OFFICE", office1, office1, "OFFICE", "issue", s5offOffice), false, "S5 off: Office hidden on own issue");
  assert.equal(stock("OFFICE", office1, office1, "OFFICE", "reject", s5offOffice), true, "S5 off: Office can still reject own");
  assert.equal(stock("OFFICE", office2, office1, "OFFICE", "approve", s5offOffice), true, "S5 off: other Office approves");
  assert.equal(stock("OFFICE", office1, field, "FIELD", "approve", s5offOffice), true, "S5 off: Office still approves Field");
  assert.equal(stock("ADMIN", admin, office1, "OFFICE", "approve", s5offMgr), false, "Admin never approves stock use");

  // ---- S5 ON (default): Manager has no stock-use buttons; Office can approve own ----
  const s5on = defaultCaps();
  const s5onOffice = officeCaps();
  assert.equal(stock("MANAGER", manager, office1, "OFFICE", "approve", s5on), false, "S5 on: Manager hidden on Office row");
  assert.equal(stock("MANAGER", manager, field, "FIELD", "approve", s5on), false, "S5 on: Manager hidden on Field row");
  assert.equal(stock("OFFICE", office1, office1, "OFFICE", "approve", s5onOffice), true, "S5 on: Office approves own");
  assert.equal(stock("OFFICE", office1, field, "FIELD", "approve", s5onOffice), true, "S5 on: Office approves Field");

  // ---- S4 OFF (default): a Manager cannot act on their own restock; another Manager can ----
  const s4off = defaultCaps();
  assert.equal(restock("MANAGER", manager, manager, s4off), false, "S4 off: Manager hidden on own restock");
  assert.equal(restock("MANAGER", otherManager, manager, s4off), true, "S4 off: other Manager can review");
  assert.equal(restock("MANAGER", manager, office1, s4off), true, "S4 off: Manager can review Office restock");
  assert.equal(restock("ADMIN", admin, manager, s4off), false, "Admin never reviews restock");
  assert.equal(restock("OFFICE", office1, office1, s4off), false, "Office never reviews restock");

  // ---- S4 ON: a Manager may approve, reject or reopen their own restock; Admin still cannot ----
  const s4on = { ...defaultCaps(), canApproveOwnRestock: true };
  assert.equal(restock("MANAGER", manager, manager, s4on), true, "S4 on: Manager can act on own restock");
  assert.equal(restock("MANAGER", otherManager, manager, s4on), true, "S4 on: other Manager still can");
  assert.equal(restock("ADMIN", admin, manager, s4on), false, "S4 on: Admin still cannot");
  assert.equal(restock("OFFICE", office1, office1, s4on), false, "S4 on: Office still cannot");

  // ---- Capabilities missing: hide self-approval and the S5-off Manager path (stricter) ----
  assert.equal(stock("MANAGER", manager, office1, "OFFICE", "approve", null), false, "no caps: Manager hidden");
  assert.equal(stock("OFFICE", office1, office1, "OFFICE", "approve", null), false, "no caps: Office own approve hidden");
  assert.equal(stock("OFFICE", office1, field, "FIELD", "approve", null), true, "no caps: Office can still approve others");
  assert.equal(restock("MANAGER", manager, manager, null), false, "no caps: own restock hidden");
  assert.equal(restock("MANAGER", otherManager, manager, null), true, "no caps: other Manager still can (S4 default off)");
  assert.equal(report("MANAGER", manager, manager, "approve", null), false, "no caps: own drilling approve hidden");
  assert.equal(report("MANAGER", manager, field, "approve", null), true, "no caps: Manager can still approve others' reports");

  // ---- Drilling S2/S3: own approve hidden, reject and others' approve still shown ----
  const noOwn = { ...officeCaps(), canApproveOwnDrillingReport: false };
  assert.equal(report("OFFICE", office1, office1, "approve", noOwn), false, "S2 off: Office own approve hidden");
  assert.equal(report("OFFICE", office1, office1, "reject", noOwn), true, "S2 off: Office own reject still shown");
  assert.equal(report("OFFICE", office1, field, "approve", noOwn), true, "S2 off: Office can approve a Field report");
  const noOwnMgr = { ...defaultCaps(), canApproveOwnDrillingReport: false };
  assert.equal(report("MANAGER", manager, manager, "approve", noOwnMgr), false, "S3 off: Manager own approve hidden");
  assert.equal(report("MANAGER", manager, field, "approve", noOwnMgr), true, "S3 off: Manager can approve others");
  assert.equal(report("ADMIN", admin, admin, "approve", noOwnMgr), false, "S3 off: Admin own approve hidden");
  const s1off = { ...officeCaps(), canDecideDrillingReports: false, canApproveOwnDrillingReport: false };
  assert.equal(report("OFFICE", office1, field, "approve", s1off), false, "S1 off: Office hidden on others");
  assert.equal(report("OFFICE", office1, field, "reject", s1off), false, "S1 off: Office reject hidden too");
  assert.equal(report("MANAGER", manager, field, "approve", s1off), true, "S1 off: Manager still can");

  // ---- The Approvals page must call these helpers (not a looser role-level flag) ----
  const here = dirname(fileURLToPath(import.meta.url));
  const page = readFileSync(join(here, "../src/app/approvals/page.tsx"), "utf8");
  const card = readFileSync(join(here, "../src/app/approvals/approvals-workspace-card.tsx"), "utf8");
  assert.match(page, /canActOnStockUsage/);
  assert.match(page, /canActOnRequisition/);
  assert.match(page, /canActOnDrillingReport/);
  assert.match(page, /canDecideInventoryRow/);
  assert.match(card, /canDecideInventoryRow\(row,/);
  assert.match(card, /View only/);
  assert.doesNotMatch(
    card,
    /disabled=\{!canManageInventoryApprovals \|\| actingRowId === row\.id\}/,
    "inventory buttons must not share a single role-level disabled flag"
  );

  console.log("GF-6 approvals buttons passed: S5 off shows Manager buttons only on Office-created rows; S5 on hides them; S4 on/off matches the restock guard; missing capabilities stay stricter; the page uses the same helpers as the server.");
}

main();
