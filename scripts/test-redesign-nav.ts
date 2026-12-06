// Redesign A slice 1 section 3 and 7 (landing): navigation rules. No database.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { canAccess } from "../src/lib/auth/permissions";
import { getAllowedHomeHref, getDefaultRouteForRole } from "../src/lib/auth/landing";
import { getPermissionForPath } from "../src/lib/auth/route-permissions";
import { COST_ROLES } from "../src/lib/cost-visibility";
import { navItems, isNavItemAllowedForRole } from "../src/lib/navigation";
import { clearSidebarNav, isSidebarLinkActive, hrefForMode, isTabActive, phoneTabsForRole, scopePickerModes, SIDEBAR_GROUPS } from "../src/lib/redesign-nav";
import { visibleSidebarNavGroups } from "../src/lib/sidebar-nav";
import { canUseLaunchGlobe } from "../src/lib/auth/workspace-launch-access";
import { isClearPage } from "../src/lib/clear-pages";

const labels = (role: string, costsVisible: boolean) => phoneTabsForRole(role, { costsVisible }).map((tab) => tab.label);

// Phone tab bar by role (the "More" tab is always added by the component).
assert.deepEqual(labels("FIELD", false), ["Projects", "Plod", "Safety"]);
// REWORK: the Plod tab opens the new one-screen plod form (/plod), not the reports list.
assert.equal(phoneTabsForRole("FIELD", { costsVisible: false })[1].href, "/plod");
assert.equal(getPermissionForPath("/plod"), "drilling:submit", "the plod page needs drilling:submit");
assert.equal(isTabActive(phoneTabsForRole("FIELD", { costsVisible: false })[1], "/plod"), true);
assert.deepEqual(labels("FIELD", true), ["Projects", "Plod", "Safety"], "Field never gets Money or Approvals, even with the toggle ON");
assert.deepEqual(labels("OFFICE", true), ["Projects", "Approvals", "Money", "Safety"], "Office follows the mockup order: Projects, Approvals, Money, Safety (More is the last tab)");
assert.deepEqual(labels("MANAGER", true), ["Projects", "Approvals", "Money", "Safety"]);
assert.deepEqual(labels("ADMIN", true), ["Projects", "Approvals", "Money", "Safety"]);
// Money needs the cost toggle: with costs OFF the tab is gone, nothing takes its place.
assert.deepEqual(labels("MANAGER", false), ["Projects", "Approvals", "Safety"]);
assert.deepEqual(labels("OFFICE", false), ["Projects", "Approvals", "Safety"]);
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

// REWORK: the laptop sidebar is the mockup's (round1 after/*-desktop.png). Office/Manager/Admin: Work (Overview, Projects, Approvals),
// Money (Profit, Expenses), Workshop (Maintenance, Inventory, Rigs), Company (Safety, People, Settings); Field: Projects, Plod, Safety with no
// group titles. Pages the mockup does not show stay reachable under a collapsed "More". Links never grant: role permission first, money
// only with pageMoneyVisible, and a route the scope hides carries ?workspace=.
const sideLabels = (role: string, costsVisible: boolean) => clearSidebarNav(role, { costsVisible, mode: "all-projects" }).groups.map((g) => [g.title, g.items.map((i) => i.label)]);
assert.deepEqual(sideLabels("ADMIN", true), [["Work", ["Overview", "Projects", "Approvals"]], ["Money", ["Profit", "Expenses"]], ["Workshop", ["Maintenance", "Inventory", "Rigs"]], ["Company", ["Safety", "People", "Settings"]]]);
assert.deepEqual(sideLabels("MANAGER", false).map(([t]) => t), ["Work", "Workshop", "Company"], "costs OFF: no Money group");
assert.deepEqual(sideLabels("FIELD", true), [[null, ["Projects", "Plod", "Safety"]]], "Field: three items, no titles, never money");
assert.equal(clearSidebarNav("FIELD", { costsVisible: true, mode: "project" }).groups[0].items[1].href, "/plod");
assert.ok(!clearSidebarNav("FIELD", { costsVisible: true, mode: "project" }).more.some((i) => /workspace-launch|globe/i.test(i.href + i.label)), "no globe for Field");
const adminSide = clearSidebarNav("ADMIN", { costsVisible: true, mode: "all-projects" });
assert.equal(adminSide.groups[0].items.find((i) => i.label === "Approvals")!.href, "/approvals?workspace=workshop", "a scoped-out route carries the mode");
assert.equal(adminSide.groups[0].items.find((i) => i.label === "Approvals")!.badge, "approvals");
for (const role of COST_ROLES) {
  for (const costsVisible of [true, false]) {
    const nav = clearSidebarNav(role, { costsVisible, mode: "project" });
    for (const item of [...nav.groups.flatMap((g) => g.items), ...nav.more]) {
      const permission = getPermissionForPath(item.href.split("?")[0]);
      assert.ok(permission && canAccess(role, permission), `${role} may open ${item.href}`);
      if (item.label === "Profit" || item.label === "Expenses") assert.ok(costsVisible && canAccess(role, "finance:view"), `${role}: money link only with money visible`);
    }
    const all = new Set([...nav.groups.flatMap((g) => g.items), ...nav.more].map((i) => i.href.split("?")[0]));
    for (const item of navItems.filter((n) => isNavItemAllowedForRole(role, n) && !n.href.startsWith("/inventory/"))) {
      assert.ok(all.has(item.href), `${role}: ${item.label} (${item.href}) is still reachable from the sidebar`);
    }
  }
}

// Landing: Field starts on the project list, not the globe (with the launch flag on or off); the others are unchanged.
for (const flag of [undefined, "true", "false"]) {
  if (flag === undefined) delete process.env.NEXT_PUBLIC_ENABLE_WORKSPACE_LAUNCH;
  else process.env.NEXT_PUBLIC_ENABLE_WORKSPACE_LAUNCH = flag;
  assert.equal(getDefaultRouteForRole("FIELD"), "/projects", `Field lands on /projects (flag ${flag})`);
  assert.equal(getAllowedHomeHref("FIELD"), "/projects");
  assert.ok(canAccess("FIELD", getPermissionForPath("/projects")!));
}
// Office, Manager and Admin land on Approvals after sign-in (workshop-scoped so the page is not hidden), whatever the workspace-launch flag says.
// /workspace-launch still sends Office to "/" if they open that route directly.
const approvalsHome = "/approvals?workspace=workshop&projectId=all&clientId=all&rigId=all";
for (const flag of [undefined, "true", "false"]) {
  if (flag === undefined) delete process.env.NEXT_PUBLIC_ENABLE_WORKSPACE_LAUNCH;
  else process.env.NEXT_PUBLIC_ENABLE_WORKSPACE_LAUNCH = flag;
  for (const role of ["OFFICE", "MANAGER", "ADMIN"] as const) {
    assert.equal(getDefaultRouteForRole(role), approvalsHome, `${role} lands on Approvals (flag ${flag})`);
    assert.equal(getAllowedHomeHref(role), approvalsHome, `${role} home is Approvals (flag ${flag})`);
  }
}
assert.match(readFileSync("src/app/workspace-launch/page.tsx", "utf8"), /role === "OFFICE"[\s\S]{0,80}redirect\("\/"\)/, "/workspace-launch still sends Office to / if they open that route");
delete process.env.NEXT_PUBLIC_ENABLE_WORKSPACE_LAUNCH;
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

// REWORK: the globe is gone from Field (no menu entry, no layer, and /workspace-launch sends Field to the project list). The route stays
// for the other roles, who still land on it.
assert.equal(canUseLaunchGlobe("FIELD"), false, "no globe for Field");
assert.equal(canUseLaunchGlobe("MECHANIC"), false);
assert.equal(canUseLaunchGlobe("ADMIN"), true);
assert.match(readFileSync("src/app/workspace-launch/page.tsx", "utf8"), /role === "FIELD"[\s\S]{0,80}redirect\("\/projects"\)/);

// REWORK shell: the rebuilt pages draw the mockup header themselves, so the generic top bar is not shown there.
assert.equal(isClearPage("/plod"), true);
assert.equal(isClearPage("/approvals"), true);
assert.equal(isClearPage("/spending/profit"), true);
assert.equal(isClearPage("/projects"), true);
assert.equal(isClearPage("/projects/abc"), true); // Scout F-RA8: the project overview draws its own mockup header
assert.equal(isClearPage("/projects/setup"), false);
assert.equal(isClearPage("/spending"), false);
assert.match(readFileSync("src/components/layout/app-shell.tsx", "utf8"), /clearPage \? null : \(\s*<Topbar/);
assert.match(sidebar, /clearSidebarNav\(/, "the sidebar renders the mockup groups");
assert.match(readFileSync("src/components/layout/view-switch.tsx", "utf8"), /cl-seg/, "Simple | Detailed is the mockup segmented control");

// Expenses opens the expense transactions (there is no /spending/expenses index page; only the per-category ledger lives under it).
{
  const money = clearSidebarNav("ADMIN", { costsVisible: true, mode: "project" }).groups.find((g) => g.title === "Money")!;
  const expenses = money.items.find((i) => i.key === "expenses")!;
  assert.ok(expenses.href.startsWith("/spending?view=transactions"), expenses.href);
  assert.equal(isSidebarLinkActive(expenses, "/spending/expenses/Fuel"), true);
  assert.equal(isSidebarLinkActive(expenses, "/spending"), false);
}
assert.match(readFileSync("src/app/spending/profit/profit-page-client.tsx", "utf8"), /\/spending\?\$\{new URLSearchParams\(\{ view: "transactions"/, "See all expenses opens the transactions");

console.log("redesign nav: ok");
