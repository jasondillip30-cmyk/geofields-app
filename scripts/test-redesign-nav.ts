// Redesign A slice 1 section 3 and 7 (landing): navigation rules. No database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { canAccess } from "../src/lib/auth/permissions";
import { getAllowedHomeHref, getDefaultRouteForRole } from "../src/lib/auth/landing";
import { getPermissionForPath } from "../src/lib/auth/route-permissions";
import { COST_ROLES } from "../src/lib/cost-visibility";
import { navItems, isNavItemAllowedForRole } from "../src/lib/navigation";
import { hrefForMode, isTabActive, phoneTabsForRole, scopePickerModes, SIDEBAR_GROUPS } from "../src/lib/redesign-nav";
import { visibleSidebarNavGroups } from "../src/lib/sidebar-nav";

const labels = (role: string, costsVisible: boolean) => phoneTabsForRole(role, { costsVisible }).map((tab) => tab.label);

// Phone tab bar by role (the "More" tab is always added by the component).
assert.deepEqual(labels("FIELD", false), ["Projects", "Plod", "Safety"]);
assert.deepEqual(labels("FIELD", true), ["Projects", "Plod", "Safety"], "Field never gets Money or Approvals, even with the toggle ON");
assert.deepEqual(labels("OFFICE", true), ["Approvals", "Projects", "Money", "Safety"], "Office: Approvals first");
assert.deepEqual(labels("MANAGER", true), ["Projects", "Approvals", "Money", "Safety"]);
assert.deepEqual(labels("ADMIN", true), ["Projects", "Approvals", "Money", "Safety"]);
// Money needs the cost toggle: with costs OFF the tab is gone, nothing takes its place.
assert.deepEqual(labels("MANAGER", false), ["Projects", "Approvals", "Safety"]);
assert.deepEqual(labels("OFFICE", false), ["Approvals", "Projects", "Safety"]);
assert.deepEqual(phoneTabsForRole("ADMIN", { costsVisible: undefined }).map((t) => t.key), ["projects", "approvals", "safety"], "costs unknown fails closed");
assert.deepEqual(labels("MECHANIC", false), ["Maintenance", "Workshop", "Safety"]);
assert.deepEqual(labels("STAFF", false).includes("Money"), false);
assert.deepEqual(phoneTabsForRole(null, { costsVisible: true }), []);
assert.deepEqual(phoneTabsForRole("OWNER", { costsVisible: true }), []);

for (const role of COST_ROLES) {
  for (const costsVisible of [true, false]) {
    const tabs = phoneTabsForRole(role, { costsVisible });
    assert.ok(tabs.length <= 4, `${role}: at most four tabs plus More`);
    for (const tab of tabs) {
      const [path] = tab.href.split("?");
      const permission = getPermissionForPath(path);
      assert.ok(permission && canAccess(role, permission), `${role} may open ${tab.href}`);
    }
  }
}

// Active tab matching; "/" lights nothing.
const projectsTab = phoneTabsForRole("FIELD", { costsVisible: false })[0];
assert.equal(isTabActive(projectsTab, "/projects"), true);
assert.equal(isTabActive(projectsTab, "/projects/abc"), true);
assert.equal(isTabActive(projectsTab, "/projectsX"), false);
assert.equal(isTabActive(projectsTab, "/"), false);

// A tab for a route the mode hides carries the recommended mode; an allowed one is untouched.
assert.equal(hrefForMode("/approvals", "all-projects"), "/approvals?workspace=workshop");
assert.equal(hrefForMode("/approvals", "workshop"), "/approvals");
assert.equal(hrefForMode("/projects", "all-projects"), "/projects");
assert.equal(hrefForMode("/spending?view=drilling-reports", "workshop"), "/spending?view=drilling-reports&workspace=project");
assert.equal(hrefForMode("/safety-incidents", "workshop"), "/safety-incidents", "no mode rule, unchanged");

// Scope picker: Mechanic is fixed to Workshop (no picker), Field has no Workshop, everyone else has all three.
assert.deepEqual(scopePickerModes("MECHANIC"), []);
assert.deepEqual(scopePickerModes("FIELD"), ["all-projects", "project"]);
assert.deepEqual(scopePickerModes("ADMIN"), ["all-projects", "project", "workshop"]);
assert.deepEqual(scopePickerModes(null), []);

// Sidebar groups are Work / Money / Workshop / Company and no existing nav item was lost.
assert.deepEqual(SIDEBAR_GROUPS.map((g) => g.title), ["Work", "Money", "Workshop", "Company"]);
const grouped = new Set(SIDEBAR_GROUPS.flatMap((g) => g.labels));
for (const label of ["Dashboard", "Projects", "Purchase Requests", "Services", "Clients", "Employees", "Rigs", "Breakdowns", "Maintenance", "Workshop Updates", "Safety Incidents", "Hours and rates", "Inventory", "Approvals", "Project Operations", "Activity Log", "Settings"]) {
  assert.ok(grouped.has(label), `${label} still in the sidebar`);
  assert.ok(navItems.some((item) => item.label === label), `${label} is a real nav item`);
}
for (const role of COST_ROLES) {
  for (const mode of ["all-projects", "project", "workshop"] as const) {
    for (const group of visibleSidebarNavGroups(role, mode)) {
      for (const item of group.items) assert.ok(isNavItemAllowedForRole(role, item), `${role}/${mode} ${item.label} allowed`);
    }
  }
}
assert.deepEqual(visibleSidebarNavGroups("FIELD", "project").flatMap((g) => g.items.map((i) => i.label)).includes("Project Operations"), true, "Field keeps Project Operations (drilling:view); its money stays hidden by the cost rules");

// Landing: Field starts on the project list, not the globe (with the launch flag on or off); the others are unchanged.
for (const flag of [undefined, "true", "false"]) {
  if (flag === undefined) delete process.env.NEXT_PUBLIC_ENABLE_WORKSPACE_LAUNCH;
  else process.env.NEXT_PUBLIC_ENABLE_WORKSPACE_LAUNCH = flag;
  assert.equal(getDefaultRouteForRole("FIELD"), "/projects", `Field lands on /projects (flag ${flag})`);
  assert.equal(getAllowedHomeHref("FIELD"), "/projects");
  assert.ok(canAccess("FIELD", getPermissionForPath("/projects")!));
}
delete process.env.NEXT_PUBLIC_ENABLE_WORKSPACE_LAUNCH;
assert.equal(getDefaultRouteForRole("ADMIN"), "/workspace-launch");
assert.equal(getDefaultRouteForRole("OFFICE"), "/workspace-launch");
assert.ok(getDefaultRouteForRole("MECHANIC").startsWith("/maintenance?workspace=workshop"));

// Wiring (source): the tab bar is phone-only, Globe and Logout moved into More, the Scope picker sits in the sidebar.
const tabBar = readFileSync("src/components/layout/phone-tab-bar.tsx", "utf8");
assert.match(tabBar, /lg:hidden/);
assert.match(tabBar, /Globe view/);
assert.match(tabBar, /Log out/);
assert.match(readFileSync("src/components/layout/app-shell.tsx", "utf8"), /<PhoneTabBar/);
const sidebar = readFileSync("src/components/ui/sidebar.tsx", "utf8");
assert.match(sidebar, /<ScopePicker \/>/);
assert.match(sidebar, /setWorkspaceMode\(mode\)/);
const topbar = readFileSync("src/components/layout/topbar.tsx", "utf8");
assert.doesNotMatch(topbar, /aria-label="Open navigation menu"/, "no phone hamburger: the tab bar replaces it");
assert.doesNotMatch(topbar, />\s*Logout\s*<\/button>\s*\) : null\}/, "no phone Logout in the header");

console.log("redesign nav: ok");
