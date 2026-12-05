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
  plod: { key: "plod", label: "Plod", href: "/spending?view=drilling-reports", match: ["/spending/drilling-reports", "/drilling-reports"], anyOf: ["drilling:view", "drilling:submit"] },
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
