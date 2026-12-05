// GF-7 F2/F3: Approvals labels PROJECT_SERVICE correctly, and the Services nav item
// is visible in every workspace mode for Office/Manager/Admin only.
import assert from "node:assert/strict";

import { formatRequisitionType } from "../src/app/approvals/approvals-page-utils";
import { iconMap, navGroups, visibleSidebarNavGroups } from "../src/lib/sidebar-nav";

assert.equal(formatRequisitionType("PROJECT_SERVICE"), "Project service");
assert.equal(formatRequisitionType("INVENTORY_STOCK_UP"), "Inventory stock-up");
assert.equal(formatRequisitionType("LIVE_PROJECT_PURCHASE"), "Project purchase");
assert.equal(formatRequisitionType("MAINTENANCE_PURCHASE"), "Maintenance");

for (const mode of ["all-projects", "project", "workshop"] as const) {
  for (const role of ["ADMIN", "MANAGER", "OFFICE"] as const) {
    const items = visibleSidebarNavGroups(role, mode).flatMap((group) => group.items);
    const services = items.find((item) => item.label === "Services");
    assert.equal(services?.href, "/services", `${role} should see /services in ${mode}`);
  }
  for (const role of ["MECHANIC", "FIELD", "STAFF"] as const) {
    const items = visibleSidebarNavGroups(role, mode).flatMap((group) => group.items);
    assert.ok(!items.some((item) => item.label === "Services"), `${role} should not see Services in ${mode}`);
  }
}

// Redesign A renamed the groups (Work, Money, Workshop, Company). The intent is unchanged: Services sits right after Purchase Requests.
const coreWorkflow = navGroups.find((group) => group.labels.includes("Purchase Requests"));
assert.ok(coreWorkflow, "the group holding Purchase Requests is missing");
assert.equal(coreWorkflow.title, "Money");
const purchaseRequestsIndex = coreWorkflow.labels.indexOf("Purchase Requests");
assert.ok(purchaseRequestsIndex >= 0, "Purchase Requests is missing from the Money group");
assert.equal(coreWorkflow.labels[purchaseRequestsIndex + 1], "Services");
assert.ok(iconMap.Services, "Services sidebar icon is missing");

console.log("GF-7 Approvals service label and Services nav visibility passed.");
