// Redesign A slice 1, section 3: navigation. Pure helpers (no React) so the role rules are tested without a browser.
//  - Phone: a bottom tab bar. Field: Projects, Plod, Safety, More. Office: Approvals first. Manager and Admin: Projects, Approvals, Money,
//    Safety, More. Globe and Logout live under More.
//  - Laptop: a light grouped sidebar (Work, Money, Workshop, Company) with the workspace Scope picker at its top.
// Tabs never grant anything: a tab shows only when the role already has the page's permission, and Money only when money is visible
// (finance:view AND the cost toggle, pageMoneyVisible). The workspace mode still decides which routes exist; a tab for a route the current
// mode hides carries `?workspace=<recommended mode>` so one tap lands on the page instead of the "hidden in this mode" card.
import { canAccess, type Permission } from "@/lib/auth/permissions";
import { pageMoneyVisible } from "@/lib/cost-visibility-pages";
import { resolveWorkspaceRouteRule, type WorkspaceMode } from "@/lib/workspace-mode";

export interface NavTab {
  key: string;
  label: string;
  href: string;
  /** Pathname prefixes that light the tab. */
  match: string[];
}

interface TabSpec extends NavTab {
  /** Any one of these permissions lets the role see the tab. */
  anyOf: Permission[];
  /** Money tab: also needs the cost toggle ON (pageMoneyVisible). */
  money?: boolean;
}

const TAB: Record<string, TabSpec> = {
  projects: { key: "projects", label: "Projects", href: "/projects", match: ["/projects"], anyOf: ["projects:view"] },
  // REWORK: the one-screen plod form (mockup plod-phone.png) at /plod.
  plod: { key: "plod", label: "Plod", href: "/plod", match: ["/plod"], anyOf: ["drilling:submit"] },
  approvals: { key: "approvals", label: "Approvals", href: "/approvals", match: ["/approvals"], anyOf: ["reports:view"] },
  money: { key: "money", label: "Money", href: "/spending/profit", match: ["/spending/profit", "/spending/expenses"], anyOf: ["finance:view"], money: true },
  safety: { key: "safety", label: "Safety", href: "/safety-incidents", match: ["/safety-incidents"], anyOf: ["safety:report"] },
  maintenance: { key: "maintenance", label: "Maintenance", href: "/maintenance", match: ["/maintenance"], anyOf: ["maintenance:view"] },
  workshop: { key: "workshop", label: "Workshop", href: "/workshop-updates", match: ["/workshop-updates"], anyOf: ["workshop-updates:view"] },
  inventory: { key: "inventory", label: "Inventory", href: "/inventory", match: ["/inventory"], anyOf: ["inventory:view"] },
  requests: { key: "requests", label: "Requests", href: "/expenses", match: ["/expenses", "/purchasing"], anyOf: ["requisitions:view"] }
};

const TAB_ORDER_BY_ROLE: Record<string, string[]> = {
  FIELD: ["projects", "plod", "safety"],
  OFFICE: ["approvals", "projects", "money", "safety"],
  MANAGER: ["projects", "approvals", "money", "safety"],
  ADMIN: ["projects", "approvals", "money", "safety"],
  MECHANIC: ["maintenance", "workshop", "safety"],
  STAFF: ["inventory", "requests", "safety"]
};

/** The bottom tab bar for a role, before the always-present "More" tab. At most four. A role not listed gets none (More only). */
export function phoneTabsForRole(role: string | null | undefined, options: { costsVisible: boolean | null | undefined }): NavTab[] {
  if (!role || !(role in TAB_ORDER_BY_ROLE)) return [];
  const tabs: NavTab[] = [];
  for (const key of TAB_ORDER_BY_ROLE[role]) {
    const spec = TAB[key];
    if (!spec.anyOf.some((permission) => safeCanAccess(role, permission))) continue;
    if (spec.money && !pageMoneyVisible(role, options.costsVisible === true)) continue;
    tabs.push({ key: spec.key, label: spec.label, href: spec.href, match: spec.match });
  }
  return tabs.slice(0, 4);
}

function safeCanAccess(role: string, permission: Permission) {
  try {
    return canAccess(role as Parameters<typeof canAccess>[0], permission);
  } catch {
    return false;
  }
}

/** Is this tab the current page? "/" never lights a tab. */
export function isTabActive(tab: NavTab, pathname: string) {
  return tab.match.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}

/**
 * Adds `workspace=<recommended mode>` to an href whose route the current mode hides, so the tap switches scope and lands on the page.
 * An href the mode already allows (or a route with no mode rule) is returned unchanged.
 */
export function hrefForMode(href: string, mode: WorkspaceMode): string {
  const [path, query = ""] = href.split("?");
  const rule = resolveWorkspaceRouteRule(path);
  if (!rule || rule.allowedModes.includes(mode)) return href;
  const params = new URLSearchParams(query);
  params.set("workspace", rule.recommendedMode);
  return `${path}?${params.toString()}`;
}

/** Sidebar groups (laptop), by nav label. Same labels as src/lib/navigation.ts; the mode and the role still filter them. */
export const SIDEBAR_GROUPS: ReadonlyArray<{ title: string; labels: readonly string[] }> = [
  { title: "Work", labels: ["Dashboard", "Projects", "Approvals", "Breakdowns", "Rigs", "Clients", "Safety Incidents", "Hours and rates"] },
  { title: "Money", labels: ["Project Operations", "Purchase Requests", "Services"] },
  { title: "Workshop", labels: ["Maintenance", "Workshop Updates", "Inventory"] },
  { title: "Company", labels: ["Employees", "Activity Log", "Settings"] }
];

/** Scope picker options for the top of the sidebar: the three workspace modes a role may use (Mechanic is fixed to Workshop, Field has no Workshop). */
export function scopePickerModes(role: string | null | undefined): WorkspaceMode[] {
  if (!role || role === "MECHANIC") return [];
  if (role === "FIELD") return ["all-projects", "project"];
  return ["all-projects", "project", "workshop"];
}

// ---- REWORK: the mockup laptop sidebar (geofields-team/redesign/round1/after/*-desktop.png) ----

export type SidebarIcon =
  | "overview" | "projects" | "approvals" | "profit" | "expenses" | "maintenance" | "inventory" | "rigs" | "safety" | "people" | "settings"
  | "plod" | "list";

export interface SidebarLink {
  key: string;
  label: string;
  href: string;
  match: string[];
  icon: SidebarIcon;
  /** "approvals": shows the waiting count. */
  badge?: "approvals";
}

interface SidebarSpec extends Omit<SidebarLink, "href"> {
  href: string;
  permission: Permission;
  money?: boolean;
}

const S = (key: string, label: string, href: string, permission: Permission, icon: SidebarIcon, extra: Partial<SidebarSpec> = {}): SidebarSpec => ({
  key, label, href, permission, icon, match: [href.split("?")[0]], ...extra
});

const MOCKUP_GROUPS: Array<{ title: string; items: SidebarSpec[] }> = [
  { title: "Work", items: [
    S("overview", "Overview", "/", "dashboard:view", "overview", { match: [] }),
    S("projects", "Projects", "/projects", "projects:view", "projects"),
    S("approvals", "Approvals", "/approvals", "reports:view", "approvals", { badge: "approvals" })
  ] },
  { title: "Money", items: [
    S("profit", "Profit", "/spending/profit", "finance:view", "profit", { money: true }),
    S("expenses", "Expenses", "/spending?view=transactions", "finance:view", "expenses", { money: true, match: ["/spending/expenses"] })
  ] },
  { title: "Workshop", items: [
    S("maintenance", "Maintenance", "/maintenance", "maintenance:view", "maintenance"),
    S("inventory", "Inventory", "/inventory", "inventory:view", "inventory"),
    S("rigs", "Rigs", "/rigs", "rigs:view", "rigs")
  ] },
  { title: "Company", items: [
    S("safety", "Safety", "/safety-incidents", "safety:report", "safety", { match: ["/safety-incidents"] }),
    S("people", "People", "/employees", "employees:view", "people"),
    S("settings", "Settings", "/settings", "settings:manage", "settings")
  ] }
];

const FIELD_ITEMS: SidebarSpec[] = [
  S("projects", "Projects", "/projects", "projects:view", "projects"),
  S("plod", "Plod", "/plod", "drilling:submit", "plod"),
  S("safety", "Safety", "/safety-incidents", "safety:report", "safety", { match: ["/safety-incidents"] })
];

/** Pages the mockup does not draw, kept one click away under a collapsed "More" (nothing the role could open before is lost). */
const MORE_ITEMS: SidebarSpec[] = [
  S("clients", "Clients", "/clients", "clients:view", "list"),
  S("breakdowns", "Breakdowns", "/breakdowns", "breakdowns:view", "list"),
  S("operations", "Project Operations", "/spending", "drilling:view", "list"),
  S("summaries", "Drilling Summaries", "/drilling-summaries", "drilling:view", "list"),
  S("purchase", "Purchase Requests", "/expenses", "requisitions:view", "list"),
  S("services", "Services", "/services", "requisitions:view", "list"),
  S("workshop-updates", "Workshop Updates", "/workshop-updates", "workshop-updates:view", "list"),
  S("hours", "Hours and rates", "/safety-incidents/hours", "safety:report", "list"),
  S("activity", "Activity Log", "/activity-log", "reports:view", "list"),
  S("rigs", "Rigs", "/rigs", "rigs:view", "rigs"),
  S("inventory", "Inventory", "/inventory", "inventory:view", "inventory"),
  S("maintenance", "Maintenance", "/maintenance", "maintenance:view", "maintenance")
];

const FIELD_ONLY = new Set(["FIELD"]);

/**
 * The laptop sidebar for a role: the mockup groups (or Field's three items), then `more` (collapsed). A link shows only when the role has the
 * route's permission, money links only with pageMoneyVisible, Services only for the roles navigation.ts allows, and every href goes through
 * hrefForMode so a route the current scope hides switches scope in one click.
 */
export function clearSidebarNav(role: string | null | undefined, options: { costsVisible: boolean | null | undefined; mode: WorkspaceMode }) {
  if (!role) return { groups: [] as Array<{ title: string | null; items: SidebarLink[] }>, more: [] as SidebarLink[] };
  const allowed = (spec: SidebarSpec) =>
    safeCanAccess(role, spec.permission) &&
    (!spec.money || pageMoneyVisible(role, options.costsVisible === true)) &&
    (spec.key !== "services" || ["ADMIN", "MANAGER", "OFFICE"].includes(role));
  const link = (spec: SidebarSpec): SidebarLink => ({
    key: spec.key, label: spec.label, href: hrefForMode(spec.href, options.mode), match: spec.match, icon: spec.icon, ...(spec.badge ? { badge: spec.badge } : {})
  });
  const groups: Array<{ title: string | null; items: SidebarLink[] }> = FIELD_ONLY.has(role)
    ? [{ title: null, items: FIELD_ITEMS.filter(allowed).map(link) }]
    : MOCKUP_GROUPS.map((group) => ({ title: group.title, items: group.items.filter(allowed).map(link) })).filter((group) => group.items.length > 0);
  const shown = new Set(groups.flatMap((group) => group.items.map((item) => item.key)));
  const more: SidebarLink[] = [];
  for (const spec of MORE_ITEMS) {
    if (shown.has(spec.key) || !allowed(spec)) continue;
    shown.add(spec.key);
    more.push(link(spec));
  }
  return { groups, more };
}

/** Is this sidebar link the current page? Overview lights only on "/". */
export function isSidebarLinkActive(item: SidebarLink, pathname: string) {
  if (item.key === "overview") return pathname === "/";
  if (item.key === "safety") return pathname === "/safety-incidents" || (pathname.startsWith("/safety-incidents/") && !pathname.startsWith("/safety-incidents/hours"));
  if (item.key === "operations") return pathname === "/spending" || pathname.startsWith("/spending/drilling-reports");
  return item.match.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}
